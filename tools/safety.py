#!/usr/bin/env python3
"""Safety checks for a release, run by .github/workflows/pre-release.yml before anything reaches the test server.
They also run here: python3 tools/safety.py [--release].

  secrets        no webhook, token or private key in any tracked file, and no data file of a server
  private-words  none of the words in the PRIVATE_WORDS environment variable (a GitHub secret: names, emails) in any
                 tracked file; only the file and line are printed, never the word
  manifest       the extension asks for no permission, host or manifest key beyond the lists below
  game-page      the scripts that run on the game's page (manifest content_scripts) make no input (no synthetic
                 events or clicks) and read no memory, canvas or game internals: the site's rules
  pages          the extension's pages put no text in as HTML (Live logs from other people are shown there)
  widget         the in-game widget makes no network request and knows nothing of the crew code, the server or
                 secrets: it gets names, tracks, laps and scores by message only
  version        (--release) the version is newer than every released one, and release-notes/<version>.md says
                 what changed (the tester reads it)

A new permission, host or key is not wrong in itself: it is added to the lists here, so the pull request shows it.
"""
import json, os, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PERMISSIONS = {'storage'}
HOSTS = {'https://discord.com/api/webhooks/*', 'https://discordapp.com/api/webhooks/*'}
OPTIONAL_HOSTS = {'https://*/*', 'http://*/*'}         # the crew server the player enters, asked for at Save
GAME_PAGES = {'https://nfsu2.xyz/*', 'https://www.nfsu2.xyz/*'}
MANIFEST_KEYS = {'manifest_version', 'name', 'version', 'description', 'permissions', 'host_permissions',
                 'optional_host_permissions', 'background', 'content_scripts', 'options_ui', 'action'}
EXTENSION_PAGES = ['options.js', 'nuke.js', 'nuke-film.js', 'log.js', 'admin.js', 'options.html', 'log.html', 'admin.html']

SECRETS = [
    ('a Discord webhook', re.compile(r'discord(?:app)?\.com/api/webhooks/\d{15,}/[\w-]{20,}')),
    ('a GitHub token', re.compile(r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})')),
    ('a private key', re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----')),
    ('an AWS key', re.compile(r'\bAKIA[0-9A-Z]{16}\b')),
    ('a Slack token', re.compile(r'\bxox[abprs]-[A-Za-z0-9-]{10,}')),
    ('an admin key or its hash', re.compile(r'ADMIN_KEY(?:_HASH)?\s*[=:]\s*["\']?[A-Za-z0-9_-]{32,}')),
    ('a Cloudflare API token', re.compile(r'CLOUDFLARE_API_TOKEN\s*[=:]\s*["\']?[A-Za-z0-9_-]{30,}')),
]
NEVER_TRACKED = [re.compile(p) for p in (r'(^|/)\.dev\.vars$', r'(^|/)\.env(\..*)?$', r'(^|/)crews\.json(\.tmp)?$',
                                         r'\.jsonl$', r'(^|/)\.wrangler/', r'(^|/)node_modules/')]

GAME_PAGE_RULES = [
    ('a synthetic input event', re.compile(r'new\s+(?:Keyboard|Mouse|Pointer|Input|Touch|Wheel|Focus)Event\b')),
    ('dispatchEvent', re.compile(r'\.dispatchEvent\s*\(')),
    ('a click made by the script', re.compile(r'\.click\s*\(\s*\)')),
    ('execCommand', re.compile(r'\bexecCommand\s*\(')),
    ('the game\'s memory', re.compile(r'\b(?:WebAssembly|HEAP(?:8|16|32|U8|U16|U32|F32|F64)|wasmMemory|_malloc)\b')),
    ('reading the canvas', re.compile(r'\b(?:getImageData|readPixels|toDataURL|toBlob|captureStream)\s*\(')),
    ('the page\'s own objects', re.compile(r'\bwindow\.wrappedJSObject\b|\bunsafeWindow\b')),
]
EVERYWHERE = [
    ('eval', re.compile(r'(?<![\w.])eval\s*\(')),
    ('new Function', re.compile(r'\bnew\s+Function\s*\(')),
    ('code from the network', re.compile(r'<script[^>]+src=["\']?https?:|importScripts\s*\(\s*["\']https?:|import\s*\(\s*["\']https?:')),
    ('chrome.debugger', re.compile(r'\bchrome\.debugger\b')),
]
PAGE_RULES = [('HTML from text', re.compile(r'\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write\s*\('))]
WIDGET_RULES = [
    ('a network request', re.compile(r'\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon')),
    ('the crew code, the server or a secret', re.compile(r'crewCode|crewServer|CREW_SERVER|secret', re.I)),
    ('storage of the page', re.compile(r'\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b')),
]

failed = []


def report(check, problems):
    if problems:
        failed.append(check)
        print(f'FAIL {check}')
        for p in problems:
            print(f'       {p}')
    else:
        print(f'ok   {check}')


def tracked():
    out = subprocess.run(['git', 'ls-files', '-z'], cwd=ROOT, capture_output=True, check=True).stdout
    return [f for f in out.decode().split('\0') if f]


def text_of(name):
    data = (ROOT / name).read_bytes()
    if b'\0' in data[:4096]:
        return None                  # binary (the test fixtures)
    return data.decode('utf-8', errors='replace')


def scan(files, rules, strip_comments=True):
    problems = []
    for name in files:
        text = text_of(name) or ''
        for i, line in enumerate(text.splitlines(), 1):
            code = re.sub(r'^\s*//.*$|\s//\s.*$', '', line) if strip_comments else line
            for what, rule in rules:
                if rule.search(code):
                    problems.append(f'{name}:{i}: {what}')
    return problems


def check_secrets(files):
    problems = [f'{f}: should not be in the repository' for f in files if any(p.search(f) for p in NEVER_TRACKED)]
    problems += scan([f for f in files if text_of(f) is not None], SECRETS, strip_comments=False)
    report('secrets', problems)


def check_private_words(files):
    words = [w.strip().lower() for w in re.split(r'[,\n]', os.environ.get('PRIVATE_WORDS', '')) if len(w.strip()) >= 3]
    if not words:
        print('skip private-words (PRIVATE_WORDS is not set)')
        return
    problems = []
    for name in files:
        text = text_of(name)
        if text is None:
            continue
        for i, line in enumerate(text.lower().splitlines(), 1):
            if any(w in line for w in words):
                problems.append(f'{name}:{i}: a private word')
        if any(w in name.lower() for w in words):
            problems.append(f'{name}: a private word in the file name')
    report(f'private-words ({len(words)} words)', problems)


def check_manifest(m):
    problems = []
    for key, allowed in (('permissions', PERMISSIONS), ('host_permissions', HOSTS),
                         ('optional_host_permissions', OPTIONAL_HOSTS)):
        for p in sorted(set(m.get(key, [])) - allowed):
            problems.append(f'{key}: {p}')
    for key in sorted(set(m) - MANIFEST_KEYS):
        problems.append(f'manifest key: {key}')
    for cs in m.get('content_scripts', []):
        for p in sorted(set(cs.get('matches', [])) - GAME_PAGES):
            problems.append(f'content script on {p}')
        if cs.get('all_frames') or cs.get('world') == 'MAIN':
            problems.append('content script in every frame or in the page\'s own world')
    report('manifest', problems)


def check_code(m):
    game = sorted({f for cs in m.get('content_scripts', []) for f in cs.get('js', [])})
    report(f'game-page ({", ".join(game)})', scan(game, GAME_PAGE_RULES + EVERYWHERE))
    report('pages', scan(EXTENSION_PAGES, PAGE_RULES + EVERYWHERE))
    ext = sorted(set(p.name for p in ROOT.glob('*.js')) - set(game) - set(EXTENSION_PAGES))
    report(f'background ({", ".join(ext)})', scan(ext, EVERYWHERE))
    report('widget', scan(['widget/main.js', 'widget/index.html'], WIDGET_RULES + EVERYWHERE))


def version_key(v):
    return tuple(int(x) for x in v.split('.'))


def check_version(m):
    problems = []
    version = m.get('version', '')
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        problems.append(f'version {version!r}: should be like 0.6.1')
    else:
        tags = subprocess.run(['git', 'tag', '--list', 'v*'], cwd=ROOT, capture_output=True, text=True).stdout.split()
        released = sorted((t[1:] for t in tags if re.fullmatch(r'v\d+\.\d+\.\d+', t)), key=version_key)
        if released and version_key(version) <= version_key(released[-1]):
            problems.append(f'version {version} is not newer than the last release, {released[-1]}: '
                            'raise it in manifest.json')
        notes = ROOT / 'release-notes' / f'{version}.md'
        if not notes.exists() or not notes.read_text(encoding='utf-8').strip():
            problems.append(f'release-notes/{version}.md is missing: what changed, for the tester and the release')
    report(f'version ({version})', problems)


def main():
    release = '--release' in sys.argv[1:]
    files = tracked()
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    check_secrets(files)
    check_private_words(files)
    check_manifest(manifest)
    check_code(manifest)
    if release:
        check_version(manifest)
    if failed:
        sys.exit(f'\n{len(failed)} safety check(s) failed: {", ".join(failed)}')
    print('\nall safety checks passed')


if __name__ == '__main__':
    main()
