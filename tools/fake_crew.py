#!/usr/bin/env python3
"""Fake crew mates for a live test: three members on a crew server, so the board in the game is not empty.

  python3 tools/fake_crew.py CODE [--server http://127.0.0.1:8787]

- Dimitris follows you. When you start a race he joins the same one (same track, laps, online flag and start), with
  a score near yours; he finishes a few seconds after you. In an online race the board must hide his score
  ("ίδιος αγώνας") until both of you finish; offline it shows it.
- Ravi drives his own drift races on "Bayview Docks" (about 2 minutes each), with a short free roam between them.
- Maria played earlier tonight: her bests are on the board, but she is offline.

Only for a test server: it writes members under these three names. Stop it with Ctrl+C.
"""
import argparse, hashlib, json, random, re, sys, time, urllib.request
from datetime import datetime, timedelta

FAKE = ('Dimitris', 'Ravi', 'Maria')
DAY_CUTOFF_H = 6


def day_of(ms):
    return (datetime.fromtimestamp(ms / 1000) - timedelta(hours=DAY_CUTOFF_H)).strftime('%Y-%m-%d')


def now_ms():
    return int(time.time() * 1000)


class Server:
    def __init__(self, base, code):
        self.base, self.code = base.rstrip('/'), code

    def pull(self):
        with urllib.request.urlopen(f'{self.base}/crews/{self.code}/members.json', timeout=5) as r:
            return json.loads(r.read()) or {}

    def push(self, key, member):
        # Each fake member owns its entry with a secret made from the crew code and its name, so a restart of this
        # tool can still write it. (The extension makes a random secret instead.)
        secret = hashlib.sha256(f'fake-crew|{self.code}|{key}'.encode()).hexdigest()
        req = urllib.request.Request(f'{self.base}/crews/{self.code}/members/{key}.json', method='PUT',
                                     data=json.dumps(member).encode(),
                                     headers={'Content-Type': 'application/json', 'X-Crew-Secret': secret})
        urllib.request.urlopen(req, timeout=5).read()


def member(name, ms):
    return {'v': 1, 'name': name, 'day': day_of(ms), 'updated': ms, 'races': 0, 'roam': 0, 'now': {'mode': 'idle'},
            'best': {}}


def keep_best(m, key, name, laps, kind, score, car, ms):
    old = m['best'].get(key)
    if not old or score > old['s']:
        m['best'][key] = {'n': name, 'l': laps, 'k': kind, 's': score, 'c': car, 't': ms}
    m['races'] += 1


class Dimitris:
    """Mirrors the real player's race."""
    def __init__(self):
        self.m = member('Dimitris', now_ms())
        self.factor = 1.0
        self.race_id = None
        self.finish_at = 0
        self.final = 0

    def step(self, you, ms):
        yn = (you or {}).get('now') or {}
        if yn.get('mode') != 'race':
            if self.race_id:
                print('Dimitris: ο αγώνας τελείωσε, πάει free roam', flush=True)
            self.race_id = None
            self.m['now'] = {'mode': 'roam', 'district': 'City Core'}
            return
        rid = (yn.get('track'), yn.get('laps'), yn.get('started'))
        if rid != self.race_id:
            self.race_id, self.finish_at, self.final = rid, 0, 0
            self.factor = random.choice([0.88, 0.94, 1.04, 1.1])
            print(f"Dimitris: μπαίνει στον ίδιο αγώνα ({yn.get('name')}, {'online' if yn.get('network') else 'offline'})"
                  f", θα κάνει ×{self.factor} τους πόντους σου", flush=True)
        # finish_at: 0 while racing, the time he will finish once you have, -1 when he has finished.
        if yn.get('finished') and self.finish_at == 0:
            self.finish_at = ms + 8000
            self.final = int((yn.get('score') or 0) * self.factor)
        if self.finish_at > 0 and ms >= self.finish_at:
            key = f"{yn.get('track')}|{yn.get('laps')}|{1 if yn.get('reverse') else 0}"
            keep_best(self.m, key, yn.get('name') or '?', yn.get('laps') or 0, yn.get('kind') or 'drift',
                      self.final, 'Mazda RX-8', ms)
            print(f'Dimitris: τερμάτισε με {self.final:,}', flush=True)
            self.finish_at = -1
        score = self.final if self.finish_at else int((yn.get('score') or 0) * self.factor)
        self.m['now'] = {**yn, 'score': score, 'finished': self.finish_at == -1}


class Ravi:
    """His own drift races, about 2 minutes each, then 20 s of free roam."""
    KEY, NAME, LAPS = '9001|2|0', 'Bayview Docks', 2

    def __init__(self):
        self.m = member('Ravi', now_ms())
        self.m['roam'] = 18450
        self.start = now_ms()
        self.score = 0

    def step(self, _you, ms):
        t = (ms - self.start) / 1000
        if t < 120:
            if random.random() < 0.35:
                self.score += random.randint(4000, 26000)
            self.m['now'] = {'mode': 'race', 'kind': 'drift', 'track': 9001, 'name': self.NAME, 'laps': self.LAPS,
                             'lap': 1 if t < 60 else 2, 'score': self.score, 'finished': False, 'network': True,
                             'started': self.start}
        elif t < 140:
            if self.m['now'].get('mode') == 'race':
                keep_best(self.m, self.KEY, self.NAME, self.LAPS, 'drift', self.score, 'Nissan 350Z', ms)
                print(f'Ravi: τερμάτισε στο {self.NAME} με {self.score:,}', flush=True)
            self.m['now'] = {'mode': 'roam', 'district': 'Coal Harbor'}
            if random.random() < 0.1:
                self.m['roam'] = max(self.m['roam'], random.randint(9000, 26000))
        else:
            self.start, self.score = ms, 0


def maria(ms):
    m = member('Maria', ms - 3600 * 1000)
    m['updated'] = ms - 3600 * 1000                      # an hour ago: offline, but tonight's bests stay
    m['races'], m['roam'] = 3, 12000
    keep_best(m, Ravi.KEY, Ravi.NAME, Ravi.LAPS, 'drift', 512300, 'Toyota Supra', ms - 3600 * 1000)
    m['now'] = {'mode': 'idle'}
    return m


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('code', help='the crew code, e.g. 7K2Q-M9XD')
    ap.add_argument('--server', default='http://127.0.0.1:8787')
    a = ap.parse_args()
    code = a.code.strip().upper()
    if not re.fullmatch(r'[0-9A-Z]{4}-[0-9A-Z]{4}', code):
        sys.exit('ο κωδικός είναι σαν 7K2Q-M9XD')
    srv = Server(a.server, code)
    d, r = Dimitris(), Ravi()
    srv.push('Maria', maria(now_ms()))
    print(f'Ψεύτικοι φίλοι στην crew {code} στο {a.server}. Ctrl+C για τέλος.', flush=True)
    seen = None
    while True:
        ms = now_ms()
        try:
            members = srv.pull()
            for m in members.values():         # the server's clock, moved to ours with "age"
                if isinstance(m.get('age'), (int, float)):
                    off = ms - (m['updated'] + m['age'])
                    m['updated'] += off
                    if (m.get('now') or {}).get('started'):
                        m['now']['started'] += off
            real = [m for k, m in members.items() if k not in FAKE and ms - (m.get('updated') or 0) < 45000]
            you = max(real, key=lambda m: m.get('updated') or 0) if real else None
            if (you or {}).get('name') != seen:
                seen = (you or {}).get('name')
                print(f'Βλέπω online: {seen}' if seen else 'Δεν βλέπω ακόμα κανέναν αληθινό online', flush=True)
            for bot in (d, r):
                bot.step(you, ms)
                bot.m['updated'] = ms
                bot.m['day'] = day_of(ms)
                srv.push(bot.m['name'], bot.m)
        except OSError as e:
            print('ο server δεν απαντάει:', e, flush=True)
        time.sleep(3)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
