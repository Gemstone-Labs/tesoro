//! Runs the deploy-time ELF checks of Agave's upgradeable loader (program-runtime/src/deploy.rs `deploy_program`:
//! `morph_into_deployment_environment`, `Executable::load`, `verify::<RequisiteVerifier>`) and the CLI's syscall
//! check on local .so files, at a given cluster's feature set, without touching the chain.
//!
//! Run it through scripts/check-sbf-deployable.sh, which reads the cluster's active features.
//!
//! usage: sbf-deploy-verify features                      prints every feature id this Agave knows, one per line
//!        sbf-deploy-verify check <active.txt> <a.so>...  active.txt: one active feature id per line ("all" = every feature)
//!        sbf-deploy-verify syscalls <a.so>...            each file's syscall names, read with the runtime's own decoder
use {
    agave_feature_set::{FeatureSet, FEATURE_NAMES},
    solana_program_runtime::{
        deploy::morph_into_deployment_environment,
        execution_budget::SVMTransactionExecutionBudget,
        invoke_context::InvokeContext,
        solana_sbpf::{
            ebpf,
            elf::Executable,
            verifier::{LocalVerifier, RequisiteVerifier},
        },
    },
    solana_pubkey::Pubkey,
    solana_syscalls::create_program_runtime_environment,
    std::{process::ExitCode, str::FromStr, sync::Arc},
};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("features") => {
            for (id, name) in FEATURE_NAMES.iter() {
                println!("{id}\t{name}");
            }
            ExitCode::SUCCESS
        }
        Some("check") if args.len() >= 3 => check(&args[1], &args[2..]),
        Some("syscalls") if args.len() >= 2 => syscalls(&args[1..]),
        _ => {
            eprintln!("usage: sbf-deploy-verify features | check <active.txt|all> <file.so>... | syscalls <file.so>...");
            ExitCode::from(2)
        }
    }
}

fn check(active: &str, files: &[String]) -> ExitCode {
    let features = if active == "all" {
        FeatureSet::all_enabled()
    } else {
        let mut set = FeatureSet::default();
        let text = std::fs::read_to_string(active).expect("read the active feature list");
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let id = Pubkey::from_str(line).expect("feature id");
            assert!(FEATURE_NAMES.contains_key(&id), "feature {id} is unknown to this Agave");
            set.activate(&id, 0);
        }
        set
    };
    let svm = features.runtime_features();
    println!(
        "feature set: {} active; disable_sbpf_v0_v1_v2_deployment={} disable_sbpf_v0_execution={} reenable_sbpf_v0_execution={}",
        features.active().len(),
        svm.disable_sbpf_v0_v1_v2_deployment,
        svm.disable_sbpf_v0_execution,
        svm.reenable_sbpf_v0_execution
    );
    let runtime = create_program_runtime_environment(&svm, &SVMTransactionExecutionBudget::new_with_defaults(svm.raise_cpi_nesting_limit_to_8), false, false)
        .expect("runtime environment");
    println!("execution accepts SBPF {:?}", runtime.get_config().enabled_sbpf_versions);
    let mut failed = false;
    for file in files {
        let elf = std::fs::read(file).expect("read the program file");
        let deployment = morph_into_deployment_environment(runtime.clone(), svm.disable_sbpf_v0_v1_v2_deployment)
            .expect("deployment environment");
        let range = deployment.get_config().enabled_sbpf_versions.clone();
        let result = Executable::<InvokeContext>::load(&elf, Arc::new(deployment))
            .map_err(|e| format!("load: {e}"))
            .and_then(|exe| {
                exe.verify::<RequisiteVerifier>().map_err(|e| format!("verify: {e}"))?;
                // The loader does not check an SBPFv3 program's syscalls at deploy; `solana program deploy` does, with this
                // verifier. A syscall behind a feature the cluster has not activated is unregistered here.
                exe.verify::<LocalVerifier>().map_err(|e| format!("syscalls: {e}"))?;
                // The loader also loads the program for execution with the runtime environment after the deploy.
                Executable::<InvokeContext>::load(&elf, Arc::clone(&*runtime))
                    .map_err(|e| format!("execution load: {e}"))
                    .map(|exe| exe.get_sbpf_version())
            });
        match result {
            Ok(version) => println!("OK      {file}: SBPF {version:?}, {} bytes, deployment accepts {range:?}", elf.len()),
            Err(e) => {
                failed = true;
                println!("REFUSED {file}: {e} (deployment accepts {range:?})");
            }
        }
    }
    if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}

/// Prints `<file name> <syscall names, sorted>` per file: every `call` with source register 0 in the code the runtime
/// would execute, named through the runtime's syscall registry (every feature on). scripts/check-sbf-deployable.sh
/// compares it with what scripts/check-sbf-syscalls.py read from the same file.
fn syscalls(files: &[String]) -> ExitCode {
    let features = FeatureSet::all_enabled().runtime_features();
    let budget = SVMTransactionExecutionBudget::new_with_defaults(features.raise_cpi_nesting_limit_to_8);
    let runtime = create_program_runtime_environment(&features, &budget, false, false).expect("runtime environment");
    for file in files {
        let elf = std::fs::read(file).expect("read the program file");
        let exe = Executable::<InvokeContext>::load(&elf, Arc::clone(&*runtime)).expect("load the program file");
        assert!(exe.get_sbpf_version().static_syscalls(), "{file}: not an SBPFv3 file");
        let (_, text) = exe.get_text_bytes();
        let mut names = std::collections::BTreeSet::new();
        let mut pc = 0;
        while (pc + 1) * ebpf::INSN_SIZE <= text.len() {
            let insn = ebpf::get_insn(text, pc);
            if insn.opc == ebpf::LD_DW_IMM {
                pc += 1;
            } else if insn.opc == ebpf::CALL_IMM && insn.src == 0 {
                let key = insn.imm as u32;
                names.insert(match runtime.get_function_registry().lookup_by_key(key) {
                    Some((name, _)) => String::from_utf8_lossy(name).into_owned(),
                    None => format!("0x{key:08x}"),
                });
            }
            pc += 1;
        }
        let name = std::path::Path::new(file).file_name().and_then(|n| n.to_str()).unwrap_or(file);
        println!("{name} {}", names.into_iter().collect::<Vec<_>>().join(" "));
    }
    ExitCode::SUCCESS
}
