#!/usr/bin/env python3
"""NFSU2 crew server: the shared scoreboard behind the extension's crew codes. Standard library only, one file,
Python 3.9+; free to host anywhere Python runs.

  python3 crew_server.py [--host 0.0.0.0] [--port N] [--file crews.json] [--trust-proxy] [--cert C --key K]

The port is taken from --port, else from the SERVER_PORT (Pterodactyl panels) or PORT environment variable,
else 8787. The crews are kept in --file (default crews.json beside this script, mode 0600), saved every 5 s.

  GET    /                                   -> {"ok": true}
  GET    /crews/{code}/members.json          -> the crew's members (each with "age": ms since its last update,
                                                and "claimed": whether it holds its name)
  PUT    /crews/{code}/members/{id}.json     <- one member; header X-Crew-Secret -> {"ok": true, "members": ...}
  GET    /crews/{code}/members/{id}.json     -> what the server keeps under this id ("Download my data"):
                                                {"member": ..., "log": ...}; header X-Crew-Secret
  DELETE /crews/{code}/members/{id}.json     -> leave the crew: the entry and its Live log go; header X-Crew-Secret
                                                (or X-Admin-Key: whoever runs the server removes any member)
  POST   /feedback                           <- {"text": ..., "v": "0.8.0"}: why a player pressed the nuke, kept
                                                without a name, an id or an address
  GET    /admin/crews.json                   -> the crews, with X-Admin-Key
  GET    /crews/{code}/logs.json             -> the Live logs the crew's extensions sent, with X-Admin-Key
  GET    /admin/feedback.json                -> the feedback, newest first, with X-Admin-Key

The admin key is made on the admin's computer from an admin name and a password (PBKDF2, as a player's login); the
server keeps only its SHA-256, the CREW_ADMIN_HASH environment variable (tools/crew_admin.py set-password --print
makes it). So neither the password nor the key is stored here. Without it nobody is admin. An address that gives 10
wrong admin keys in an hour is locked out.

Security model:
- The crew code (8 random characters) is what lets someone read a crew. Only the admin can list crews.
- A member entry belongs to whoever first wrote it with a secret (X-Crew-Secret, 32+ random characters made by the
  extension). Only the same secret can change or delete it. The server keeps a SHA-256 of it, never the secret.
- One name per crew, first come first served (409 "name taken"): names that differ only in case, accents,
  symbols or look-alike letters count as the same. A name is freed when its holder leaves the crew or does not
  play for 7 days.
- Each extension may send its Live log with its updates (the player can turn this off): lines of text, bounded
  in number and length, kept 7 days, readable only with the admin key.
- Members are rebuilt field by field from what the extension sends (unknown fields are dropped, strings and numbers
  are bounded), so nobody can store anything but a scoreboard entry. Never a position on the map.
- Times are the server's: "updated" is set on arrival and a member's clock offset is taken out of its race start,
  so players with wrong clocks still show as online and are still matched as being in the same race.
- Limits against abuse: request size, requests per address, new crews and new members per address, members per
  crew, crews in all, connections at once, and a timeout on slow or idle connections. Members not heard from in 30 days go.
- Run it behind HTTPS (a tunnel or a reverse proxy that adds it), so codes and secrets are not sent in clear.
  With --trust-proxy the client address is read from CF-Connecting-IP or X-Forwarded-For (only behind a proxy).
"""
import argparse, hashlib, hmac, json, os, re, ssl, sys, threading, time, unicodedata
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CODE = r'[0-9A-Z]{4}-[0-9A-Z]{4}'
KEY = r'[A-Za-z0-9_-]{1,32}'
SECRET = re.compile(r'[A-Za-z0-9_-]{32,128}')
KINDS = {'circuit', 'sprint', 'drag', 'drift', 'streetx', 'url'}
BEST_KEY = re.compile(r'\d{1,7}\|\d{1,2}\|[01]')
DAY = re.compile(r'\d{4}-\d{2}-\d{2}')

MAX_BODY = 8 * 1024
MAX_MEMBERS = 16             # per crew
MAX_BEST = 20                # tracks per member per evening
NEW_CREWS_PER_HOUR = 10      # per address
NEW_ENTRIES_PER_HOUR = 30    # per address: members added to any crew
WRONG_SECRETS_PER_HOUR = 10  # per address and entry: then that address is locked out of that entry for the hour
KEEP_DAYS = 30
LOG_KEEP_DAYS = 7            # Live log lines sent by the extensions
LOG_LINES = 200              # kept per member
LOG_LINE_CHARS = 200
LOG_LINES_PER_PUT = 30
LOG_IDS = 24                 # members (or would-be members) with a log, per crew
WRONG_ADMIN_PER_HOUR = 10    # per address
FEEDBACK_CHARS = 1000
FEEDBACK_KEEP = 200          # the newest ones
FEEDBACK_DAYS = 90
FEEDBACK_PER_HOUR = 5        # per address
ADMIN_HASH = re.compile(r'[0-9a-f]{64}')    # the SHA-256 of the admin key, as CREW_ADMIN_HASH holds it
NAME_HOLD_DAYS = 7           # a name stays its first holder's until they leave or go this long without playing
FLUSH_S = 5
# How often the extensions ask (crew.js, Crew.due), in ms: race and roam while the crew is racing or roaming, rest
# otherwise (the heartbeat), online: how long a member counts as online. CREW_PACE, JSON such as
# {"race": 15000, "rest": 60000, "online": 90000}, slows everyone down without a new extension.
PACE = {'race': 12000, 'roam': 20000, 'rest': 35000, 'online': 45000}
RATE = 5                     # requests per second per address, with bursts up to BURST
BURST = 30
MAX_CONNECTIONS = 64
TIMEOUT_S = 10


def now_ms():
    return int(time.time() * 1000)


# ---- What a member may hold ----

def _num(x, lo, hi):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x != x:
        return None
    return min(hi, max(lo, x))


def _int(x, lo, hi):
    v = _num(x, lo, hi)
    return 0 if v is None else int(v)


def _str(x, n):
    return x.strip()[:n] if isinstance(x, str) else ''


def clean_now(n, skew):
    if not isinstance(n, dict):
        return {'mode': 'idle'}
    if n.get('mode') == 'race':
        started = _int(n.get('started'), 0, 10 ** 14)
        return {'mode': 'race', 'kind': n.get('kind') if n.get('kind') in KINDS else 'drift',
                'track': _int(n.get('track'), 0, 10 ** 7), 'name': _str(n.get('name'), 40),
                'laps': _int(n.get('laps'), 0, 99), 'lap': _int(n.get('lap'), 0, 99),
                'score': _int(n.get('score'), 0, 10 ** 10), 'finished': n.get('finished') is True,
                'network': n.get('network') is True, 'started': started + skew if started else 0}
    if n.get('mode') == 'roam':
        return {'mode': 'roam', 'district': _str(n.get('district'), 40)}
    return {'mode': 'idle'}


def clean_best(b, skew):
    out = {}
    if not isinstance(b, dict):
        return out
    for key, e in b.items():
        if len(out) >= MAX_BEST:
            break
        if not isinstance(key, str) or not BEST_KEY.fullmatch(key) or not isinstance(e, dict):
            continue
        s = _num(e.get('s'), 0, 10 ** 10)
        if s is None:
            continue
        t = _int(e.get('t'), 0, 10 ** 14)
        out[key] = {'n': _str(e.get('n'), 40), 'l': _int(e.get('l'), 0, 99),
                    'k': e.get('k') if e.get('k') in KINDS else 'drift', 's': s, 'c': _str(e.get('c'), 40),
                    't': t + skew if t else 0}
    return out


def clean_member(m, arrived):
    """The member as stored, built only from known fields; None when it is not a member."""
    if not isinstance(m, dict):
        return None
    name, updated = _str(m.get('name'), 24), _num(m.get('updated'), 0, 10 ** 14)
    if not name or updated is None or _num(m.get('v'), 0, 1000) is None:
        return None
    skew = arrived - int(updated) if updated else 0     # this member's clock against the server's
    day = m.get('day') if isinstance(m.get('day'), str) and DAY.fullmatch(m.get('day')) else ''
    return {'v': int(m['v']), 'name': name, 'day': day, 'updated': arrived,
            'races': _int(m.get('races'), 0, 100000), 'roam': _int(m.get('roam'), 0, 10 ** 10),
            'now': clean_now(m.get('now'), skew), 'best': clean_best(m.get('best'), skew)}


_CONTROL = re.compile(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]')


def clean_logs(raw, arrived):
    """Live log lines sent with a member: [{"a": ms ago, "x": text}] -> [[server time, text]]."""
    out = []
    if not isinstance(raw, list):
        return out
    for e in raw[:LOG_LINES_PER_PUT]:
        if not isinstance(e, dict) or not isinstance(e.get('x'), str):
            continue
        text = _CONTROL.sub(' ', e['x']).strip()[:LOG_LINE_CHARS]
        if text:
            out.append([arrived - _int(e.get('a'), 0, 86400 * 1000), text])
    return out


_FEEDBACK_CONTROL = re.compile(r'[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]')
VERSION = re.compile(r'\d{1,3}\.\d{1,3}\.\d{1,3}')


def clean_feedback(sent):
    """Feedback as it is kept: the text, its lines kept, cut short; the extension's version. None when there is none."""
    if not isinstance(sent, dict) or not isinstance(sent.get('text'), str):
        return None
    text = re.sub(r'\r\n?', '\n', sent['text'])
    text = re.sub(r'\n{3,}', '\n\n', _FEEDBACK_CONTROL.sub(' ', text)).strip()[:FEEDBACK_CHARS]
    if not text:
        return None
    v = sent.get('v')
    return {'text': text, 'v': v if isinstance(v, str) and VERSION.fullmatch(v) else ''}


# One name per crew. Two names are the same when they differ only in case, accents, spaces or symbols, or in
# letters that look alike (Greek or Cyrillic letters that look Latin, I l 1 i, O 0). crew.js has the same rule.
LOOKS = 'αβγεζηικμνοπρτυχωςавекмнорстухіјѕһԁӏi10'
LIKE = 'abyezhlkmnonptyxwσabekmhopctyxljshdlllo'
assert len(LOOKS) == len(LIKE)
_SAME = str.maketrans({**dict(zip(LOOKS, LIKE)), 'ß': 'ss'})


def name_key(name):
    s = unicodedata.normalize('NFKD', name)
    s = ''.join(c for c in s if not unicodedata.category(c).startswith('M'))
    s = s.lower().translate(_SAME)
    return ''.join(c for c in s if c.isalnum()) or name.strip().lower()


def secret_hash(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


# ---- Storage ----

class Store:
    def __init__(self, path, max_crews, hold_days=NAME_HOLD_DAYS):
        self.path, self.max_crews, self.hold_ms = path, max_crews, hold_days * 86400 * 1000
        self.lock, self.dirty = threading.Lock(), False
        self.crews, self.owners, self.logs = {}, {}, {}
        self.feedback = []           # [[time, text, version]], oldest first: no name, id or address
        if path and os.path.exists(path):
            with open(path) as f:
                data = json.load(f)
            if isinstance(data, dict) and data.get('v') == 2:
                self.crews, self.owners = data.get('crews') or {}, data.get('owners') or {}
                self.logs = data.get('logs') or {}
                self.feedback = data.get('feedback') or []
            elif isinstance(data, dict):                     # the first format: crews only, nobody owns an entry
                self.crews = data

    def members(self, code, at):
        with self.lock:
            crew = self.crews.get(code)
            if not crew:
                return None
            out = json.loads(json.dumps(crew))
        for key, m in out.items():
            m['age'] = max(0, at - (m.get('updated') or 0))
            m['claimed'] = self.holds_name(code, key, m, at)
            now = m.get('now') or {}
            if now.get('started'):
                now['startedAgo'] = max(0, at - now['started'])
        return out

    def holds_name(self, code, key, m, at):
        """An entry holds its name when it has an owner and played in the last NAME_HOLD_DAYS."""
        return bool(self.owners.get(code, {}).get(key)) and at - (m.get('updated') or 0) < self.hold_ms

    def put(self, code, key, member, secret, gate=None):
        """Returns (status, error) for a refusal, or None when stored. gate(new_crew, new_entry) is asked last, when
        everything else allows the member, and may refuse it with (status, error)."""
        h = secret_hash(secret)
        with self.lock:
            crew = self.crews.get(code)
            if crew is None:
                if len(self.crews) >= self.max_crews:
                    return 503, 'the server is full'
                crew = {}
            owner = self.owners.get(code, {}).get(key)
            if owner and not hmac.compare_digest(owner, h):
                return 403, 'this entry belongs to someone else'
            # First come, first served: the name stays with the entry that has it. An entry that lost it (its
            # player left long ago, or it has no owner) is dropped for the newcomer.
            nk, at, gone = name_key(member['name']), member['updated'], []
            for other, m in crew.items():
                if other != key and name_key(m.get('name') or '') == nk:
                    if self.holds_name(code, other, m, at):
                        return 409, 'name taken'
                    gone.append(other)
            if key not in crew and len(crew) - len(gone) >= MAX_MEMBERS:
                return 409, 'the crew is full'
            if gate and (not crew or key not in crew):
                refused = gate(not crew, key not in crew)
                if refused:
                    return refused
            for other in gone:
                crew.pop(other, None)
                self.owners.get(code, {}).pop(other, None)
            self.crews[code] = crew
            crew[key] = member
            self.owners.setdefault(code, {})[key] = h
            self.dirty = True
        return None

    def add_logs(self, code, key, name, lines, secret, at):
        """Keeps Live log lines under this id, if this secret wrote its log before (or it has none yet)."""
        if not lines:
            return
        h = secret_hash(secret)
        with self.lock:
            if code not in self.crews:
                return
            logs = self.logs.setdefault(code, {})
            entry = logs.get(key)
            if entry and not hmac.compare_digest(entry['h'], h):
                return
            if not entry:
                if len(logs) >= LOG_IDS:
                    del logs[min(logs, key=lambda k: logs[k]['u'])]
                entry = logs[key] = {'h': h, 'n': name, 'u': at, 'lines': []}
            entry.update(n=name, u=at)
            entry['lines'] = (entry['lines'] + lines)[-LOG_LINES:]
            self.dirty = True

    def crew_logs(self, code, at):
        with self.lock:
            crew, logs = self.crews.get(code, {}), self.logs.get(code, {})
            return {key: {'name': e['n'], 'age': max(0, at - e['u']), 'member': key in crew,
                          'lines': [[max(0, at - t), x] for t, x in e['lines']]} for key, e in logs.items()}

    def crew_list(self, at):
        with self.lock:
            out = {}
            for code in set(self.crews) | set(self.logs):
                crew, logs = self.crews.get(code, {}), self.logs.get(code, {})
                last = max([m.get('updated') or 0 for m in crew.values()] + [e['u'] for e in logs.values()] + [0])
                out[code] = {'members': len(crew), 'logs': len(logs), 'age': max(0, at - last)}
            return out

    def admin_delete(self, code, key):
        with self.lock:
            if key not in self.crews.get(code, {}):
                return 404, 'no such member'
            self._drop(code, key)
        return None

    def delete(self, code, key, secret):
        """Leaving: deletes everything under this id in this crew, the entry and its Live log, each only with the
        secret that wrote it. Nothing there is fine too: a player who left already, or a nuke that asks every crew
        it knows."""
        h = secret_hash(secret)
        with self.lock:
            owner = self.owners.get(code, {}).get(key)
            member, log = key in self.crews.get(code, {}), self.logs.get(code, {}).get(key)
            if (member and not (owner and hmac.compare_digest(owner, h))) or \
                    (log and not hmac.compare_digest(log['h'], h)):
                return 403, 'this entry belongs to someone else'
            if member:
                self._drop(code, key)
            if log:
                del self.logs[code][key]
                if not self.logs[code]:
                    del self.logs[code]
                self.dirty = True
        return None

    def mine(self, code, key, secret, at):
        """Everything kept under this id in this crew, for the player who has its secret ("Download my data"):
        (403, error) when a part belongs to another secret, else (200, {"member": ..., "log": ...})."""
        h = secret_hash(secret)
        with self.lock:
            owner = self.owners.get(code, {}).get(key)
            member, log = self.crews.get(code, {}).get(key), self.logs.get(code, {}).get(key)
            if (member and not (owner and hmac.compare_digest(owner, h))) or \
                    (log and not hmac.compare_digest(log['h'], h)):
                return 403, 'this entry belongs to someone else'
            out = {'member': None, 'log': None}
            if member:
                out['member'] = dict(json.loads(json.dumps(member)), claimed=self.holds_name(code, key, member, at))
            if log:
                out['log'] = {'name': log['n'], 'lines': [[time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(t / 1000))
                                                           + '.%03dZ' % (t % 1000), x] for t, x in log['lines']]}
            return 200, out

    def add_feedback(self, text, version, at):
        with self.lock:
            cutoff = at - FEEDBACK_DAYS * 86400 * 1000
            self.feedback = [f for f in self.feedback if f[0] >= cutoff][-(FEEDBACK_KEEP - 1):] + [[at, text, version]]
            self.dirty = True

    def feedback_list(self, at):
        cutoff = at - FEEDBACK_DAYS * 86400 * 1000
        with self.lock:
            return [{'age': max(0, at - t), 'text': x, 'v': v} for t, x, v in reversed(self.feedback) if t >= cutoff]

    def _drop(self, code, key):
        self.crews.get(code, {}).pop(key, None)
        self.owners.get(code, {}).pop(key, None)
        if not self.crews.get(code):
            self.crews.pop(code, None)
            self.owners.pop(code, None)
        self.dirty = True

    def prune(self, at):
        cutoff, log_cutoff = at - KEEP_DAYS * 86400 * 1000, at - LOG_KEEP_DAYS * 86400 * 1000
        with self.lock:
            for code in list(self.crews):
                for key in [k for k, m in self.crews[code].items() if (m.get('updated') or 0) < cutoff]:
                    self._drop(code, key)
            for code in list(self.logs):
                logs = self.logs[code]
                for key in [k for k, e in logs.items() if e['u'] < log_cutoff]:
                    del logs[key]
                    self.dirty = True
                if not logs:
                    del self.logs[code]

    def flush(self):
        with self.lock:
            if not (self.path and self.dirty):
                return
            text = json.dumps({'v': 2, 'crews': self.crews, 'owners': self.owners, 'logs': self.logs,
                               'feedback': self.feedback}, separators=(',', ':'))
            self.dirty = False
        tmp = self.path + '.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)   # codes inside: readable by us only
        with os.fdopen(fd, 'w') as f:
            f.write(text)
        os.replace(tmp, self.path)          # never a half-written file


class Limiter:
    """A token bucket per client address, and counts of the crews and entries each address made in the last hour."""
    def __init__(self, burst=BURST):
        self.lock, self.buckets, self.made, self.burst = threading.Lock(), {}, {}, burst

    def allow(self, addr):
        t = time.monotonic()
        with self.lock:
            if len(self.buckets) > 20000:
                self.buckets = {a: b for a, b in self.buckets.items() if t - b[1] < 60}
            tokens, last = self.buckets.get(addr, (self.burst, t))
            tokens = min(self.burst, tokens + (t - last) * RATE)
            ok = tokens >= 1
            self.buckets[addr] = (tokens - 1 if ok else tokens, t)
            return ok

    def locked(self, addr, entry, limit=WRONG_SECRETS_PER_HOUR):
        """Whether this address gave too many wrong secrets for this entry (or admin keys) in the last hour."""
        t = time.monotonic()
        with self.lock:
            q = self.made.get((addr, 'wrong', entry))
            while q and t - q[0] > 3600:
                q.popleft()
            return bool(q) and len(q) >= limit

    def wrong(self, addr, entry):
        with self.lock:
            self.made.setdefault((addr, 'wrong', entry), deque()).append(time.monotonic())

    def made_new(self, addr, what, per_hour):
        t = time.monotonic()
        with self.lock:
            q = self.made.setdefault((addr, what), deque())
            while q and t - q[0] > 3600:
                q.popleft()
            if len(q) >= per_hour:
                return False
            q.append(t)
            if len(self.made) > 20000:
                self.made = {a: d for a, d in self.made.items() if d}
            return True


# ---- HTTP ----

def pace():
    """PACE, with what CREW_PACE changes (numbers only; the extension keeps each within its own bounds)."""
    try:
        given = json.loads(os.environ.get('CREW_PACE') or '{}')
    except ValueError:
        given = {}
    out = dict(PACE)
    if isinstance(given, dict):
        out.update({k: int(v) for k, v in given.items()
                    if k in PACE and isinstance(v, (int, float)) and not isinstance(v, bool)})
    return out


class Handler(BaseHTTPRequestHandler):
    store = None
    limiter = None
    trust_proxy = False
    timeout = TIMEOUT_S              # slow or idle connections are closed
    server_version = 'nfsu2-crew/2'
    sys_version = ''

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Crew-Secret, X-Admin-Key')
        self.send_header('Access-Control-Max-Age', '600')

    def reply(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.cors()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def addr(self):
        if self.trust_proxy:
            cf = self.headers.get('CF-Connecting-IP')
            if cf:
                return cf.strip()
            xff = self.headers.get('X-Forwarded-For')
            if xff:
                return xff.split(',')[-1].strip()
        return self.client_address[0]

    def limited(self):
        if self.limiter.allow(self.addr()):
            return False
        self.reply(429, {'error': 'slow down'})
        return True

    def member_path(self):
        m = re.fullmatch(rf'/crews/({CODE})/members/({KEY})\.json', self.path)
        if not m:
            self.reply(404, {'error': 'not found'})
            return None
        secret = self.headers.get('X-Crew-Secret') or ''
        if not SECRET.fullmatch(secret):
            self.reply(401, {'error': 'needs X-Crew-Secret'})
            return None
        return m.group(1), m.group(2), secret

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def admin_ok(self):
        """Whether the request carries the admin key; when not, the refusal is sent."""
        addr = self.addr()
        if self.limiter.locked(addr, 'admin', WRONG_ADMIN_PER_HOUR):
            self.reply(429, {'error': 'too many wrong admin keys, try again in an hour'})
            return False
        want, given = os.environ.get('CREW_ADMIN_HASH', '').strip().lower(), self.headers.get('X-Admin-Key') or ''
        if not ADMIN_HASH.fullmatch(want) or len(given) < 32 or not hmac.compare_digest(secret_hash(given), want):
            self.limiter.wrong(addr, 'admin')
            self.reply(403, {'error': 'wrong admin key'})
            return False
        return True

    def do_GET(self):
        if self.limited():
            return
        if self.path in ('/', '/health'):
            return self.reply(200, {'ok': True})
        m = re.fullmatch(rf'/crews/({CODE})/members\.json', self.path)
        if m:
            return self.reply(200, self.store.members(m.group(1), now_ms()))
        if re.fullmatch(rf'/crews/({CODE})/members/({KEY})\.json', self.path):
            target = self.member_path()
            if not target:
                return
            code, key, secret = target
            if self.limiter.locked(self.addr(), (code, key)):
                return self.reply(429, {'error': 'too many wrong secrets for this member, try again in an hour'})
            self.store.prune(now_ms())
            status, body = self.store.mine(code, key, secret, now_ms())
            if status == 403:
                self.limiter.wrong(self.addr(), (code, key))
                return self.reply(403, {'error': body})
            return self.reply(200, body)
        logs = re.fullmatch(rf'/crews/({CODE})/logs\.json', self.path)
        if logs or self.path in ('/admin/crews.json', '/admin/feedback.json'):
            if not self.admin_ok():
                return
            if self.path == '/admin/feedback.json':
                return self.reply(200, self.store.feedback_list(now_ms()))
            return self.reply(200, self.store.crew_logs(logs.group(1), now_ms()) if logs
                              else self.store.crew_list(now_ms()))
        self.reply(404, {'error': 'not found'})

    def read_json(self):
        """The body of a PUT or a POST, parsed; None when a refusal was sent."""
        length = self.headers.get('Content-Length')
        if not length or not length.isdigit():
            self.reply(411, {'error': 'needs Content-Length'})
            return None
        if int(length) > MAX_BODY:
            self.reply(413, {'error': 'too big'})
            return None
        try:
            return {'body': json.loads(self.rfile.read(int(length)))}
        except Exception:                                    # not JSON, nested too deep, cut short
            self.reply(400, {'error': 'not json'})
            return None

    def do_POST(self):
        if self.limited():
            return
        if self.path != '/feedback':
            return self.reply(405, {'error': 'not allowed'})
        got = self.read_json()
        if got is None:
            return
        sent = clean_feedback(got['body'])
        if not sent:
            return self.reply(400, {'error': 'needs text'})
        # The address only counts against the limit, for an hour: it is not kept with the text.
        if not self.limiter.made_new(self.addr(), 'feedback', FEEDBACK_PER_HOUR):
            return self.reply(429, {'error': 'too much feedback from this address'})
        self.store.add_feedback(sent['text'], sent['v'], now_ms())
        self.reply(200, {'ok': True})

    def do_PUT(self):
        if self.limited():
            return
        target = self.member_path()
        if not target:
            return
        code, key, secret = target
        if self.limiter.locked(self.addr(), (code, key)):
            return self.reply(429, {'error': 'too many wrong secrets for this member, try again in an hour'})
        length = self.headers.get('Content-Length')
        if not length or not length.isdigit():
            return self.reply(411, {'error': 'needs Content-Length'})
        if int(length) > MAX_BODY:
            return self.reply(413, {'error': 'too big'})
        try:
            body = json.loads(self.rfile.read(int(length)))
            member = clean_member(body, now_ms())
        except Exception:                                    # not JSON, nested too deep, cut short
            return self.reply(400, {'error': 'not json'})
        if not member:
            return self.reply(400, {'error': 'needs v, name and updated'})
        addr = self.addr()

        def gate(new_crew, new_entry):
            if new_crew and not self.limiter.made_new(addr, 'crew', NEW_CREWS_PER_HOUR):
                return 429, 'too many new crews from this address'
            if new_entry and not self.limiter.made_new(addr, 'entry', NEW_ENTRIES_PER_HOUR):
                return 429, 'too many new members from this address'
            return None
        refused = self.store.put(code, key, member, secret, gate)
        if not refused or refused[0] == 409:    # a player who cannot join (name taken) is what the logs are for
            self.store.add_logs(code, key, member['name'], clean_logs(body.get('logs'), member['updated']), secret,
                                member['updated'])
        if refused:
            if refused[0] == 403:
                self.limiter.wrong(addr, (code, key))
            return self.reply(refused[0], {'error': refused[1]})
        self.reply(200, {'ok': True, 'members': self.store.members(code, now_ms()), 'pace': pace()})   # saves a GET

    def do_DELETE(self):
        if self.limited():
            return
        if self.headers.get('X-Admin-Key') is not None:
            m = re.fullmatch(rf'/crews/({CODE})/members/({KEY})\.json', self.path)
            if not m:
                return self.reply(404, {'error': 'not found'})
            if not self.admin_ok():
                return
            refused = self.store.admin_delete(m.group(1), m.group(2))
            if refused:
                return self.reply(refused[0], {'error': refused[1]})
            return self.reply(200, {'ok': True})
        target = self.member_path()
        if not target:
            return
        if self.limiter.locked(self.addr(), target[:2]):
            return self.reply(429, {'error': 'too many wrong secrets for this member, try again in an hour'})
        refused = self.store.delete(*target)
        if refused:
            if refused[0] == 403:
                self.limiter.wrong(self.addr(), target[:2])
            return self.reply(refused[0], {'error': refused[1]})
        self.reply(200, {'ok': True})

    def log_message(self, fmt, *args):
        pass


class Server(ThreadingHTTPServer):
    """At most MAX_CONNECTIONS at once; with TLS, each handshake runs in its connection's thread, with a timeout."""
    daemon_threads = True
    tls = None

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.slots = threading.BoundedSemaphore(MAX_CONNECTIONS)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            if self.tls:
                request.settimeout(Handler.timeout)
                try:
                    request = self.tls.wrap_socket(request, server_side=True)
                except (OSError, ssl.SSLError):
                    self.shutdown_request(request)
                    return
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def housekeeping(store):
    while True:
        time.sleep(FLUSH_S)
        try:
            store.prune(now_ms())
            store.flush()
        except Exception as e:                      # keep serving even if the disk is full
            print('could not save:', e, file=sys.stderr, flush=True)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    env_port = os.environ.get('SERVER_PORT') or os.environ.get('PORT')
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--port', type=int, default=int(env_port) if env_port else 8787)
    ap.add_argument('--file', default=os.path.join(here, 'crews.json'), help="'' keeps the crews in memory only")
    ap.add_argument('--max-crews', type=int, default=1000)
    ap.add_argument('--trust-proxy', action='store_true',
                    help='behind a tunnel or reverse proxy: take the client address from its headers')
    ap.add_argument('--timeout', type=float, default=TIMEOUT_S, help=argparse.SUPPRESS)    # for the tests
    ap.add_argument('--name-hold-days', type=float, default=NAME_HOLD_DAYS, help=argparse.SUPPRESS)
    ap.add_argument('--burst', type=int, default=BURST, help=argparse.SUPPRESS)
    ap.add_argument('--cert', help='serve https with this certificate (PEM)')
    ap.add_argument('--key', help='the certificate\'s private key (PEM)')
    a = ap.parse_args()

    Handler.store = Store(a.file or None, a.max_crews, a.name_hold_days)
    Handler.limiter = Limiter(a.burst)
    Handler.trust_proxy = a.trust_proxy
    Handler.timeout = a.timeout
    srv = Server((a.host, a.port), Handler)
    scheme = 'http'
    if a.cert:
        srv.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        srv.tls.minimum_version = ssl.TLSVersion.TLSv1_2
        srv.tls.load_cert_chain(a.cert, a.key)
        scheme = 'https'
    threading.Thread(target=housekeeping, args=(Handler.store,), daemon=True).start()
    print(f'crew server on {scheme}://{a.host}:{srv.server_address[1]} '
          f'({len(Handler.store.crews)} crews, saved in {a.file or "memory only"})', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        Handler.store.flush()


if __name__ == '__main__':
    main()
