"""Host tests of scripts/tablet-fix-library-apple.sh: each one builds a fake root (FIX_LIBRARY_APPLE_ROOT) that looks like the
tablet's, with /Library/Apple a link to the system volume's template, and runs the script the way the tablet gets it: the whole
file as the argument of sh -c. A stand-in for the kernel probe (FIX_LIBRARY_APPLE_CSR_CHECK) prints what
csr_check(CSR_ALLOW_UNRESTRICTED_FS) returns: 0 when SIP lets root change protected paths. csrutil cannot tell on the
tablet (it reads a local policy the tablet does not have, and says enabled in the maintenance boot too).

    python3 -I -B -m unittest discover -s scripts/tests -v
"""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'tablet-fix-library-apple.sh'
TEMPLATE = 'System/Library/Templates/Data/Library/Apple'
# Files of the template, inside signed bundles as on the tablet (where it is 53 MB).
FILES = {
    'Library/Bundles/X.bundle/Contents/Info.plist': b'bundle',
    'System/Library/Extensions/Y.kext/Contents/Info.plist': b'kext',
    'System/Library/CoreServices/XProtect.bundle/Contents/Info.plist': b'xprotect',
    'System/Library/Receipts/com.apple.files.data-template.bom': b'bom',
}
# What csr_check(CSR_ALLOW_UNRESTRICTED_FS) prints in the maintenance boot (lp-sip0 = 2, read on the tablet
# 2026-11-26) and in a normal boot.
RELAXED = '0'
ENABLED = '-1'
# The undo the script's header gives, on the fake root.
UNDO = 'cd "$FIX_LIBRARY_APPLE_ROOT/Library" && mv Apple Apple.copy && mv Apple.template-link Apple'
# Stands in for ditto: copies only the template's Library, as a copy cut short would.
SHORT_DITTO = '#!/bin/sh\nmkdir -p "$2" && cp -R "$1/Library" "$2/"\n'
# Stand in for ditto when it cannot set a flag: an error status, with the copy cut short or complete.
SHORT_DITTO_FAILING = '#!/bin/sh\nmkdir -p "$2" && cp -R "$1/Library" "$2/"\nexit 1\n'
WHOLE_DITTO_FAILING = '#!/bin/sh\n/usr/bin/ditto "$1" "$2"\nexit 1\n'
# Stands in for mv: moving the copy into place fails, every other move is done.
COPY_MV_FAILING = '#!/bin/sh\ncase "$1" in *Apple.copy) echo "mv: refused" >&2; exit 1;; esac\nexec /bin/mv "$@"\n'


class FixLibraryApple(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.root = self.work / 'root'
        self.template = self.root / TEMPLATE
        for relative, data in FILES.items():
            (self.template / relative).parent.mkdir(parents=True, exist_ok=True)
            (self.template / relative).write_bytes(data)
        (self.template / 'System/Library/InstallerSandboxes').mkdir()
        self.library = self.root / 'Library'
        self.library.mkdir()
        self.apple = self.library / 'Apple'
        os.symlink(self.template, self.apple)
        # What the run of 2026-11-25 20:55 left behind when SIP refused its rename.
        (self.library / 'Apple.new/System').mkdir(parents=True)
        self.bin = self.work / 'bin'
        self.bin.mkdir()

    def environment(self, status):
        probe = self.bin / 'csr-check'
        probe.write_text(f'#!/bin/sh\necho {status}\n')
        probe.chmod(0o755)
        return dict(os.environ, FIX_LIBRARY_APPLE_ROOT=str(self.root), FIX_LIBRARY_APPLE_CSR_CHECK=str(probe))

    def stand_in(self, name, text, status=RELAXED):
        """The environment of a run whose PATH finds a stand-in for the command name first."""
        (self.bin / name).write_text(text)
        (self.bin / name).chmod(0o755)
        environment = self.environment(status)
        environment['PATH'] = f'{self.bin}{os.pathsep}{environment["PATH"]}'
        return environment

    def run_script(self, status=RELAXED, environment=None):
        return subprocess.run(['sh', '-c', SCRIPT.read_text()], env=environment or self.environment(status),
                              capture_output=True, text=True)

    def assertUntouched(self):
        self.assertEqual(os.readlink(self.apple), str(self.template))
        self.assertFalse(os.path.lexists(self.library / 'Apple.copy'))
        self.assertFalse(os.path.lexists(self.library / 'Apple.template-link'))

    def test_converts_the_link_to_a_full_copy(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(self.apple.is_symlink())
        for relative, data in FILES.items():
            path = self.apple / relative
            # Every directory from /Library/Apple down to the file is real, and so is the file: no link anywhere in a bundle.
            chain = [self.apple / Path(*Path(relative).parts[:depth]) for depth in range(len(Path(relative).parts) + 1)]
            self.assertEqual([p for p in chain if p.is_symlink()], [], relative)
            self.assertEqual(path.read_bytes(), data)
        self.assertTrue((self.apple / 'System/Library/InstallerSandboxes').is_dir())
        self.assertEqual(os.readlink(self.library / 'Apple.template-link'), str(self.template))
        self.assertFalse(os.path.lexists(self.library / 'Apple.new'))
        self.assertFalse(os.path.lexists(self.library / 'Apple.copy'))

    def test_refuses_while_filesystem_protection_is_on(self):
        result = self.run_script(ENABLED)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('lp-sip0', result.stdout + result.stderr)
        self.assertUntouched()
        # Refused before anything changed: even the leftover of 11-25 is still there.
        self.assertTrue((self.library / 'Apple.new').is_dir())

    def test_the_real_probe_refuses_on_this_mac(self):
        # No stand-in: the script asks this Mac's kernel, where SIP protects the filesystem (csrutil status: enabled).
        environment = dict(os.environ, FIX_LIBRARY_APPLE_ROOT=str(self.root))
        result = self.run_script(environment=environment)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        # The probe ran and answered -1; an unanswered probe would say nothing.
        self.assertIn('gave -1', result.stdout)
        self.assertUntouched()

    def test_incomplete_copy_is_removed_and_nothing_renamed(self):
        (self.bin / 'ditto').write_text(SHORT_DITTO)
        (self.bin / 'ditto').chmod(0o755)
        environment = self.environment(RELAXED)
        environment['PATH'] = f'{self.bin}{os.pathsep}{environment["PATH"]}'
        result = self.run_script(environment=environment)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('incomplete', result.stdout + result.stderr)
        self.assertUntouched()

    def test_ditto_error_with_a_short_copy_removes_it_and_renames_nothing(self):
        result = self.run_script(environment=self.stand_in('ditto', SHORT_DITTO_FAILING))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('incomplete', result.stdout + result.stderr)
        self.assertUntouched()

    def test_ditto_error_with_a_complete_copy_goes_on(self):
        result = self.run_script(environment=self.stand_in('ditto', WHOLE_DITTO_FAILING))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('ditto exited 1', result.stdout)
        self.assertFalse(self.apple.is_symlink())
        self.assertEqual((self.apple / 'System/Library/Extensions/Y.kext/Contents/Info.plist').read_bytes(), b'kext')

    def test_failed_swap_puts_the_link_back(self):
        result = self.run_script(environment=self.stand_in('mv', COPY_MV_FAILING))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertUntouched()

    def test_restores_the_link_an_interrupted_swap_left(self):
        # Cut short between the two renames: no Library/Apple, the link under its backup name.
        os.rename(self.apple, self.library / 'Apple.template-link')
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(self.apple.is_symlink())
        self.assertEqual((self.apple / 'Library/Bundles/X.bundle/Contents/Info.plist').read_bytes(), b'bundle')
        self.assertEqual(os.readlink(self.library / 'Apple.template-link'), str(self.template))

    def test_flushes_the_copy_before_reporting(self):
        marker = self.work / 'synced'
        result = self.run_script(environment=self.stand_in('sync', f'#!/bin/sh\ntouch "{marker}"\n'))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(marker.exists(), 'sync was not run')

    def test_second_run_refuses_and_undo_restores_the_link(self):
        self.assertEqual(self.run_script().returncode, 0)
        second = self.run_script()
        self.assertEqual(second.returncode, 1, second.stdout + second.stderr)
        self.assertTrue(self.apple.is_dir() and not self.apple.is_symlink())
        undo = subprocess.run(['sh', '-c', UNDO], env=self.environment(RELAXED), capture_output=True, text=True)
        self.assertEqual(undo.returncode, 0, undo.stderr)
        self.assertEqual(os.readlink(self.apple), str(self.template))

    def test_script_has_no_single_quote(self):
        # The tablet gets the file as sudo sh -c '<the file>': one single quote would end the argument.
        self.assertNotIn("'", SCRIPT.read_text())


if __name__ == '__main__':
    unittest.main()
