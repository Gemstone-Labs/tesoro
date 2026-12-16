#!/usr/bin/env python3
"""Fails when a built SBF program is not SBPFv3 or calls a syscall that no deployed program of ours calls.

Devnet and mainnet deploy SBPFv3 only (SIMD-0500, feature B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g; 2026-12-14: the
loader refused an SBPFv0 upgrade with "Detected sbpf_version required by the executable which are not enabled").

A syscall behind an inactive feature gate does not exist on that cluster. LiteSVM enables every feature, so its
tests cannot catch it (2026-10-26: `sol_remaining_compute_units` passed every test and was refused at
deploy; its feature is inactive on devnet and mainnet). An SBPFv3 program names a syscall by the hash in a
`call` instruction, the loader does not check that hash at deploy, and the call fails when it runs: this check is
the only one before a live transaction.

scripts/sbf-syscalls-allowed.txt lists the syscalls the programs deployed on devnet call. A new name
must first be checked against the clusters (`solana feature status -ud` and `-um`, both must show
the feature active), then added to the list in the same change.

usage: check-sbf-syscalls.py [file.so ...]    (default: target/deploy/*.so)
       check-sbf-syscalls.py --list file.so ...   prints each file's syscall names
"""
import struct
import sys
from pathlib import Path

ALLOWED = Path(__file__).with_name("sbf-syscalls-allowed.txt")
DEPLOYABLE = 3
KNOWN_INACTIVE = {"sol_remaining_compute_units": "feature 5TuppMutoyzhUSfuYdhgzD47F92GL1g89KpCZQKqedxP is inactive on devnet and mainnet"}


def murmur3_32(data: bytes) -> int:
    """The hash an SBPFv3 `call` instruction carries for a syscall name (solana-sbpf ebpf::hash_symbol_name)."""
    mask, h = 0xFFFFFFFF, 0
    rotl = lambda x, r: ((x << r) | (x >> (32 - r))) & mask
    body = len(data) - len(data) % 4
    for i in range(0, body, 4):
        k = rotl(int.from_bytes(data[i:i + 4], "little") * 0xCC9E2D51 & mask, 15) * 0x1B873593 & mask
        h = (rotl(h ^ k, 13) * 5 + 0xE6546B64) & mask
    if len(data) > body:
        h ^= rotl(int.from_bytes(data[body:], "little") * 0xCC9E2D51 & mask, 15) * 0x1B873593 & mask
    h ^= len(data)
    h = (h ^ (h >> 16)) * 0x85EBCA6B & mask
    h = (h ^ (h >> 13)) * 0xC2B2AE35 & mask
    return h ^ (h >> 16)


def sbpf_version(data: bytes) -> int:
    """The SBPF version of an ELF64 file: its e_flags."""
    if data[:4] != b"\x7fELF" or data[4] != 2:
        raise ValueError("not an ELF64 file")
    return struct.unpack_from("<I", data, 0x30)[0]


def static_calls(data: bytes) -> tuple:
    """Of an SBPFv3 file: the syscall hashes its code calls, and how many calls to a function the linker never resolved."""
    phoff, = struct.unpack_from("<Q", data, 0x20)
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    hashes, unresolved = set(), 0
    for i in range(phnum):
        kind, flags, offset, _vaddr, _paddr, filesz = struct.unpack_from("<IIQQQQ", data, phoff + i * phentsize)
        if kind != 1 or not flags & 1:  # PT_LOAD, PF_X
            continue
        at, end = offset, offset + filesz
        while at + 8 <= end:
            opcode, regs = data[at], data[at + 1]
            if opcode == 0x18:  # lddw takes two slots
                at += 16
                continue
            if opcode == 0x85:  # call imm: source register 0 is a syscall, 1 a function of the program
                imm, = struct.unpack_from("<I", data, at + 4)
                if regs >> 4 == 0:
                    hashes.add(imm)
                elif regs >> 4 == 1 and imm == 0xFFFFFFFF:
                    unresolved += 1
            at += 8
    return hashes, unresolved


def syscalls(data: bytes) -> set:
    """Names of the syscalls an ELF64 file calls: its undefined dynamic symbols, or for SBPFv3 the hashes in its code
    (a hash that is no known name comes back as hex)."""
    if sbpf_version(data) >= 3:
        names = {murmur3_32(n.encode()): n for n in allowed() | set(KNOWN_INACTIVE)}
        return {names.get(h, f"0x{h:08x}") for h in static_calls(data)[0]}
    shoff, = struct.unpack_from("<Q", data, 0x28)
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    names = set()
    for _name, kind, _flags, _addr, offset, size, link, _info, _align, entsize in sections:
        if kind != 11:  # SHT_DYNSYM
            continue
        strtab = sections[link]
        for i in range(size // (entsize or 24)):
            st_name, _info2, _other, shndx, _value, _size = struct.unpack_from("<IBBHQQ", data, offset + i * 24)
            if shndx == 0 and st_name:
                start = strtab[4] + st_name
                names.add(data[start:data.index(b"\0", start)].decode())
    return names


def allowed() -> set:
    return {l.strip() for l in ALLOWED.read_text().splitlines() if l.strip() and not l.startswith("#")}


def violations(found: set, ok: set) -> list:
    out = []
    for name in sorted(found - ok):
        why = KNOWN_INACTIVE.get(name, "not imported by any deployed program")
        out.append(f"syscall {name}: {why}. Check `solana feature status` on devnet and mainnet, then add it to {ALLOWED.name}.")
    return out


def main(argv) -> int:
    if argv[:1] == ["--list"]:  # the inventory of each file, for scripts/check-sbf-deployable.sh to compare with the runtime's own decoder
        for a in argv[1:]:
            print(Path(a).name, " ".join(sorted(syscalls(Path(a).read_bytes()))))
        return 0
    files = [Path(a) for a in argv] or sorted(Path("target/deploy").glob("*.so"))
    if not files:
        print("error: no .so files to check", file=sys.stderr)
        return 1
    ok, bad = allowed(), []
    for f in files:
        data = f.read_bytes()
        version = sbpf_version(data)
        if version != DEPLOYABLE:
            bad.append(f"{f.name}: built as SBPFv{version}; devnet and mainnet deploy SBPFv{DEPLOYABLE} only. Build with `pnpm build:programs` (it passes --arch v{DEPLOYABLE}).")
            continue
        if static_calls(data)[1]:
            bad.append(f"{f.name}: {static_calls(data)[1]} call(s) to a function the linker did not resolve; `solana program deploy` refuses the file.")
        found = syscalls(data)
        if not found:
            bad.append(f"{f.name}: no syscall found. Every program of ours logs and calls other programs, so the scan of its code failed and proves nothing; fix {Path(__file__).name} before trusting it.")
        bad += [f"{f.name}: {v}" for v in violations(found, ok)]
    for line in bad:
        print("error: " + line, file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
