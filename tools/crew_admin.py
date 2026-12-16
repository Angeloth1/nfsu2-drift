#!/usr/bin/env python3
"""The crew server's admin: set the admin name and password, see the crews, their members and their Live logs,
remove a member.

  python3 tools/crew_admin.py set-password                set the admin name and password on the Cloudflare server
  python3 tools/crew_admin.py set-password --env test     ... on the test server (nfsu2-crew-test, the pre-release branch)
  python3 tools/crew_admin.py set-password --print        ... or print it for crew_server.py (CREW_ADMIN_HASH)
  python3 tools/crew_admin.py SERVER                       the crews
  python3 tools/crew_admin.py SERVER CODE                  a crew's members: id, name, last seen, whether they hold the name
  python3 tools/crew_admin.py SERVER CODE --logs [WHO]     the Live logs the crew's extensions sent (of one, by name or id)
  python3 tools/crew_admin.py SERVER CODE --remove WHO...  remove members (by name or id), e.g. a name held by an install
                                                           that was removed

The admin key is made here, from the admin name and the password, the same way as a player's login (PBKDF2, see
crew.js). The password never leaves this computer. The server is given only the SHA-256 of the key (set-password), so
what it stores lets nobody in; the key itself goes only in the X-Admin-Key header of an admin request, over HTTPS.
The admin page of the extension (Live log -> Admin) asks for the same name and password. Here they are asked for, or
the key is read from the CREW_ADMIN_KEY environment variable.
"""
import argparse, base64, getpass, hashlib, json, os, re, subprocess, sys, time, unicodedata, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'server'))
from crew_server import name_key  # noqa: E402  (the same names rule as the extension)

LOGIN_ITERATIONS = 210000     # as crew.js
CODE = re.compile(r'[0-9A-Z]{4}-[0-9A-Z]{4}')
# Cloudflare refuses Python's own User-Agent (Python-urllib) with "error code: 1010", before the Worker sees it.
AGENT = 'nfsu2-crew-admin'


def derive_key(name, password, iterations=LOGIN_ITERATIONS):
    """The secret crew.js deriveLogin makes from a name and a password."""
    salt = f'nfsu2-crew-login|{name_key(name)}'.encode()
    bits = hashlib.pbkdf2_hmac('sha256', unicodedata.normalize('NFC', password).encode(), salt, iterations, 32)
    return base64.urlsafe_b64encode(bits).rstrip(b'=').decode()


def ask_key(twice=False):
    if not sys.stdin.isatty():
        sys.exit('this asks for the admin name and password: run it in a terminal of your own')
    name = input('admin name: ').strip()
    if not name:
        sys.exit('no name')
    password = getpass.getpass('admin password: ')
    if len(password) < 10:
        sys.exit('the admin password needs at least 10 characters')
    if twice and getpass.getpass('again: ') != password:
        sys.exit('the two passwords differ')
    return derive_key(name, password)


def admin_key():
    key = os.environ.get('CREW_ADMIN_KEY', '').strip()
    return key if len(key) >= 32 else ask_key()


def key_hash(key):
    """What the server keeps of the admin key (crew_server.secret_hash, the Worker's sha256)."""
    return hashlib.sha256(key.encode()).hexdigest()


def set_password(print_only, env=''):
    stored = key_hash(ask_key(twice=True))
    if print_only:
        print(f"export CREW_ADMIN_HASH='{stored}'      # in the environment of crew_server.py")
        return
    cf = os.path.join(HERE, '..', 'server', 'cloudflare')
    where = f'the {env} server' if env else 'the Cloudflare server'
    print(f'putting its hash on {where} (npx wrangler secret put ADMIN_KEY_HASH --env={env}) ...')
    r = subprocess.run(['npx', 'wrangler', 'secret', 'put', 'ADMIN_KEY_HASH', f'--env={env}'], cwd=cf, input=stored,
                       text=True)
    if r.returncode:
        sys.exit('wrangler failed: is it logged in (npx wrangler login)?')
    print('done: the admin page of the extension (Live log -> Admin) logs in with this name and password')


def get(server, path, key=None):
    req = urllib.request.Request(server + path, headers={'User-Agent': AGENT, **({'X-Admin-Key': key} if key else {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read()) or {}
    except urllib.error.HTTPError as e:
        sys.exit(f'refused: {e.code} {e.read().decode(errors="replace")}')


def ago(ms):
    s = round((ms or 0) / 1000)
    return f'{s} s' if s < 120 else f'{s // 60} min' if s < 7200 else f'{s // 3600} h'


def main():
    if sys.argv[1:2] == ['set-password']:
        ap = argparse.ArgumentParser(prog='crew_admin.py set-password')
        ap.add_argument('--print', action='store_true', help='print the key for crew_server.py instead')
        ap.add_argument('--env', default='', help='a wrangler environment: test for the test server')
        a = ap.parse_args(sys.argv[2:])
        return set_password(a.print, a.env)

    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('server', help='e.g. https://nfsu2-crew.example.workers.dev')
    ap.add_argument('code', nargs='?', help='a crew code, e.g. 7K2Q-M9XD')
    ap.add_argument('--logs', nargs='?', const='', metavar='WHO', help="the crew's Live logs (or one member's)")
    ap.add_argument('--remove', nargs='+', metavar='WHO', help='remove these members (names or ids)')
    a = ap.parse_args()
    server = a.server.rstrip('/')

    if not a.code:
        crews = get(server, '/admin/crews.json', admin_key())
        if not crews:
            print('no crews')
        for code, s in sorted(crews.items(), key=lambda x: x[1].get('age', 0)):
            print(f'{code}  {s.get("members", 0):>2} members  {s.get("logs", 0):>2} logs  last {ago(s.get("age"))} ago')
        return
    code = a.code.strip().upper()
    if not CODE.fullmatch(code):
        sys.exit('the code looks like 7K2Q-M9XD')

    crew = get(server, f'/crews/{code}/members.json')
    if a.logs is not None:
        logs = get(server, f'/crews/{code}/logs.json', admin_key())
        for mid, l in sorted(logs.items(), key=lambda x: -x[1].get('age', 0)):
            if a.logs and a.logs not in (mid, l.get('name')):
                continue
            print(f'== {l.get("name")} ({mid}){"" if l.get("member") else ", not in the crew"}')
            for t, text in l.get('lines', []):
                print(time.strftime('%d/%m %H:%M:%S', time.localtime(time.time() - t / 1000)), text)
        return
    if not a.remove:
        if not crew:
            print('the crew is empty')
        for mid, m in sorted(crew.items(), key=lambda x: x[1].get('age', 0)):
            print(f'{mid}  {m.get("name", ""):<24}  seen {ago(m.get("age"))} ago  {"holds the name" if m.get("claimed") else ""}')
        return

    targets = []
    for who in a.remove:
        same = [who] if who in crew else [mid for mid, m in crew.items() if m.get('name') == who]
        if len(same) != 1:
            sys.exit(f'{len(same)} members are called {who!r}: give the id instead')
        targets.append(same[0])
    key = admin_key()     # asked once for all of them
    for target in dict.fromkeys(targets):
        req = urllib.request.Request(f'{server}/crews/{code}/members/{target}.json', method='DELETE',
                                     headers={'User-Agent': AGENT, 'X-Admin-Key': key})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                print(f'removed {crew[target].get("name")} ({target}) from {code}', json.loads(r.read()))
        except urllib.error.HTTPError as e:
            sys.exit(f'refused: {e.code} {e.read().decode(errors="replace")}')


if __name__ == '__main__':
    main()
