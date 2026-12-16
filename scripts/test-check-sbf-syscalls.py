import importlib.util
import struct
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("guard", Path(__file__).with_name("check-sbf-syscalls.py"))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def elf_with_imports(names):
    """A minimal ELF64 with a .dynsym that imports `names` (undefined symbols) and its .dynstr."""
    strtab = b"\0" + b"".join(n.encode() + b"\0" for n in names)
    offsets, at = [], 1
    for n in names:
        offsets.append(at)
        at += len(n) + 1
    symtab = struct.pack("<IBBHQQ", 0, 0, 0, 0, 0, 0) + b"".join(struct.pack("<IBBHQQ", o, 0x10, 0, 0, 0, 0) for o in offsets)
    header = bytearray(64)
    header[:5] = b"\x7fELF\x02"
    sym_off, str_off = 64, 64 + len(symtab)
    sh_off = str_off + len(strtab)
    struct.pack_into("<Q", header, 0x28, sh_off)
    struct.pack_into("<HH", header, 0x3A, 64, 3)
    null = bytes(64)
    dynsym = struct.pack("<IIQQQQIIQQ", 0, 11, 0, 0, sym_off, len(symtab), 2, 0, 8, 24)
    dynstr = struct.pack("<IIQQQQIIQQ", 0, 3, 0, 0, str_off, len(strtab), 0, 0, 1, 0)
    return bytes(header) + symtab + strtab + null + dynsym + dynstr


def v3_elf(insns):
    """A minimal SBPFv3 ELF64: one executable PT_LOAD segment holding `insns` (opcode, source register, imm)."""
    code = b"".join(struct.pack("<BBhI", op, src << 4, 0, imm) for op, src, imm in insns)
    header = bytearray(64)
    header[:5] = b"\x7fELF\x02"
    struct.pack_into("<Q", header, 0x20, 64)
    struct.pack_into("<I", header, 0x30, 3)
    struct.pack_into("<HH", header, 0x36, 56, 1)
    return bytes(header) + struct.pack("<IIQQQQQQ", 1, 1, 120, 1 << 32, 1 << 32, len(code), len(code), 8) + code


class Sbpfv3(unittest.TestCase):
    def test_the_syscall_hash_matches_the_runtime(self):
        self.assertEqual(guard.murmur3_32(b"sol_log_"), 0x207559BD)
        self.assertEqual(guard.murmur3_32(b"abort"), 0xB6FC1A11)
        self.assertEqual(guard.murmur3_32(b"sol_invoke_signed_rust"), 0xD7449092)

    def test_reads_the_syscalls_of_the_code_and_not_the_internal_calls(self):
        elf = v3_elf([(0x85, 0, 0x207559BD), (0x85, 1, 0x207559BD), (0x18, 0, 0), (0x85, 0, 0xB6FC1A11), (0x95, 0, 0)])
        self.assertEqual(guard.sbpf_version(elf), 3)
        self.assertEqual(guard.syscalls(elf), {"sol_log_"})

    def test_the_inactive_syscall_is_refused_by_name_and_an_unknown_hash_by_number(self):
        elf = v3_elf([(0x85, 0, guard.murmur3_32(b"sol_remaining_compute_units")), (0x85, 0, 0x12345678)])
        bad = guard.violations(guard.syscalls(elf), guard.allowed())
        self.assertEqual(len(bad), 2)
        self.assertIn("0x12345678", bad[0])
        self.assertIn("sol_remaining_compute_units", bad[1])

    def test_counts_a_call_the_linker_left_unresolved(self):
        self.assertEqual(guard.static_calls(v3_elf([(0x85, 1, 0xFFFFFFFF), (0x85, 1, 5)]))[1], 1)

    def test_an_sbpfv0_file_is_refused_because_no_cluster_deploys_it(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            old, new = Path(d) / "old.so", Path(d) / "new.so"
            old.write_bytes(elf_with_imports(["sol_log_"]))
            new.write_bytes(v3_elf([(0x85, 0, 0x207559BD)]))
            self.assertEqual(guard.main([str(new)]), 0)
            self.assertEqual(guard.main([str(old)]), 1)


    def test_a_file_with_no_syscall_is_refused_because_the_scan_found_nothing(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            exit_only = Path(d) / "exit_only.so"
            exit_only.write_bytes(v3_elf([(0x95, 0, 0)]))
            self.assertEqual(guard.syscalls(exit_only.read_bytes()), set())
            self.assertEqual(guard.main([str(exit_only)]), 1)


class Syscalls(unittest.TestCase):
    def test_reads_the_imported_syscall_names(self):
        self.assertEqual(guard.syscalls(elf_with_imports(["sol_log_", "sol_sha256"])), {"sol_log_", "sol_sha256"})

    def test_the_inactive_remaining_compute_units_syscall_is_refused_by_name(self):
        found = guard.syscalls(elf_with_imports(["sol_log_", "sol_remaining_compute_units"]))
        bad = guard.violations(found, guard.allowed())
        self.assertEqual(len(bad), 1)
        self.assertIn("sol_remaining_compute_units", bad[0])
        self.assertIn("inactive", bad[0])

    def test_every_syscall_of_the_deployed_programs_passes(self):
        self.assertEqual(guard.violations(guard.allowed(), guard.allowed()), [])
        self.assertIn("sol_invoke_signed_rust", guard.allowed())

    def test_an_unknown_syscall_must_be_added_to_the_list_on_purpose(self):
        self.assertTrue(guard.violations({"sol_brand_new"}, guard.allowed()))


if __name__ == "__main__":
    unittest.main()
