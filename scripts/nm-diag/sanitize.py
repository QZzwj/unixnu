#!/usr/bin/env python3
"""Redact identifying data from a tablet diagnostics report before it leaves this machine.

    sanitize.py < report.txt > report.redacted.txt [--redact WORD ...]

Removes IPv4/IPv6/MAC addresses, UUIDs, e-mail addresses, *.local host names, the user name in home paths, and
standalone hex identifiers of 16+ digits (chip/ECID-like). Pass anything else that must not leave (Wi-Fi SSID,
device name, serial) with --redact on the command line, so it is never written into this repository.
Prints a count of replacements to stderr. Standard library only.
"""
import argparse
import re
import sys

parser = argparse.ArgumentParser()
parser.add_argument('--redact', action='append', default=[], help='literal text to replace (repeatable)')
args = parser.parse_args()

RULES = [
    ('uuid', re.compile(r'\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b'), '<uuid>'),
    ('mac', re.compile(r'\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b'), '<mac>'),
    # Six or more groups, or a '::' form with hex groups on both sides. Clock times (19:18:51) and C++ names
    # (CA::WindowServer) stay.
    ('ipv6', re.compile(r'\b(?:[0-9A-Fa-f]{1,4}:){5,7}[0-9A-Fa-f]{1,4}(?:%\w+)?\b'
                        r'|\b[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*::(?:[0-9A-Fa-f]{1,4}:)*[0-9A-Fa-f]{1,4}(?:%\w+)?\b'),
     '<ipv6>'),
    ('ipv4', re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b'), '<ipv4>'),
    ('email', re.compile(r'\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b'), '<email>'),
    ('host', re.compile(r'\b[\w-]+\.local\b'), '<host>.local'),
    ('home', re.compile(r'/Users/(?!Shared\b)[^/\s]+'), '/Users/<user>'),
    ('hexid', re.compile(r'(?<![0-9A-Fa-fx])[0-9A-Fa-f]{16,}(?![0-9A-Fa-f])'), '<hexid>'),
]

text = sys.stdin.read()
counts = {}
for word in args.redact:
    if word:
        n = text.count(word)
        text = text.replace(word, '<redacted>')
        counts['literal'] = counts.get('literal', 0) + n
for name, rx, repl in RULES:
    text, n = rx.subn(repl, text)
    counts[name] = n
sys.stdout.write(text)
print('sanitize: ' + ', '.join(f'{k}={v}' for k, v in counts.items()), file=sys.stderr)
