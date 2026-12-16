#!/usr/bin/env python3
"""The crew server's admin: see a crew's members and remove one.

  python3 tools/crew_admin.py SERVER CODE                  the members: id, name, last seen, whether they hold the name
  python3 tools/crew_admin.py SERVER CODE --remove NAME    remove a member (by name, or by id)

For a name held by an install that was removed (its secret is gone with it), or someone who should not be in the crew.
The admin key is read from the CREW_ADMIN_KEY environment variable, else from ~/.config/nfsu2-drift/admin-key. On
Cloudflare it is the Worker secret ADMIN_KEY (`npx wrangler secret put ADMIN_KEY`); for crew_server.py, the server's
own CREW_ADMIN_KEY.
"""
import argparse, json, os, re, sys, urllib.error, urllib.request

KEY_FILE = os.path.expanduser('~/.config/nfsu2-drift/admin-key')


def admin_key():
    key = os.environ.get('CREW_ADMIN_KEY', '').strip()
    if not key and os.path.exists(KEY_FILE):
        with open(KEY_FILE) as f:
            key = f.read().strip()
    if len(key) < 32:
        sys.exit(f'no admin key: set CREW_ADMIN_KEY or put it in {KEY_FILE}')
    return key


def members(server, code):
    with urllib.request.urlopen(f'{server}/crews/{code}/members.json', timeout=10) as r:
        return json.loads(r.read()) or {}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('server', help='e.g. https://nfsu2-crew.example.workers.dev')
    ap.add_argument('code', help='the crew code, e.g. 7K2Q-M9XD')
    ap.add_argument('--remove', metavar='NAME_OR_ID', help='remove this member')
    a = ap.parse_args()
    server, code = a.server.rstrip('/'), a.code.strip().upper()
    if not re.fullmatch(r'[0-9A-Z]{4}-[0-9A-Z]{4}', code):
        sys.exit('the code looks like 7K2Q-M9XD')

    crew = members(server, code)
    if not a.remove:
        if not crew:
            print('the crew is empty')
        for mid, m in sorted(crew.items(), key=lambda x: x[1].get('age', 0)):
            age = round((m.get('age') or 0) / 1000)
            seen = f'{age} s' if age < 120 else f'{age // 60} min' if age < 7200 else f'{age // 3600} h'
            print(f'{mid}  {m.get("name", ""):<24}  seen {seen} ago  {"holds the name" if m.get("claimed") else ""}')
        return

    target = a.remove if a.remove in crew else None
    if not target:
        same = [mid for mid, m in crew.items() if m.get('name') == a.remove]
        if len(same) != 1:
            sys.exit(f'{len(same)} members are called {a.remove!r}: give the id instead')
        target = same[0]
    req = urllib.request.Request(f'{server}/crews/{code}/members/{target}.json', method='DELETE',
                                 headers={'X-Admin-Key': admin_key()})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            print(f'removed {crew[target].get("name")} ({target}) from {code}', json.loads(r.read()))
    except urllib.error.HTTPError as e:
        sys.exit(f'refused: {e.code} {e.read().decode(errors="replace")}')


if __name__ == '__main__':
    main()
