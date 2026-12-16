#!/usr/bin/env python3
"""The real scoreboard widget for the install tutorial, on a transparent background: python3 tools/tutorial/game_scene.py

Writes dist/tutorial/widget-race.png (mid-race: the drift board, and the crew board with who plays what) and
dist/tutorial/widget-roam.png (free roam: tonight's crew bests). The widget is rendered as in tools/preview.py; the
crew board gets the message the extension sends it. Names and scores are made up.
"""
import json, shutil, subprocess, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import preview  # noqa: E402

ROOT = preview.ROOT
OUT = ROOT / 'dist' / 'tutorial'

RACE = {'nfsu2crew': 1, 'meRacing': True, 'board': {'online': 4, 'playing': [
    {'name': 'Alex', 'me': True, 'mode': 'race', 'kind': 'drift', 'track': 'City Lights', 'lap': 2, 'laps': 3, 'score': 215778},
    {'name': 'Dimitris', 'mode': 'race', 'kind': 'drift', 'track': 'City Lights', 'lap': 2, 'laps': 3, 'same': True},
    {'name': 'Maria', 'mode': 'race', 'kind': 'drift', 'track': 'Bayview Docks', 'lap': 1, 'laps': 2, 'score': 188020},
    {'name': 'Ravi', 'mode': 'roam', 'track': 'Coal Harbor'}]}}
ROAM = {'nfsu2crew': 1, 'meRacing': False, 'board': {'online': 4, 'playing': [
    {'name': 'Alex', 'me': True, 'mode': 'roam', 'track': 'Coal Harbor'},
    {'name': 'Dimitris', 'mode': 'race', 'kind': 'drift', 'track': 'City Lights', 'lap': 1, 'laps': 3, 'score': 64210},
    {'name': 'Maria', 'mode': 'roam', 'track': 'Bayview Docks'},
    {'name': 'Ravi', 'mode': 'menu'}],
    'tonight': [{'name': 'City Lights', 'laps': 3, 'kind': 'drift', 'rows': [
        {'name': 'Alex', 'me': True, 'v': 657995}, {'name': 'Dimitris', 'v': 612440}, {'name': 'Maria', 'v': 540118}]}],
    'roam': [{'name': 'Maria', 'v': 48210}, {'name': 'Alex', 'me': True, 'v': 43461}]}}

# The crew message, as the extension posts it every 3 s (here from the page itself, which is its own parent).
SEND = """
<style>* { transition: none !important; } .pops { display: none !important; }</style>
<script>
const CREW = __CREW__;
const send = () => window.postMessage(CREW, '*');
setTimeout(send, 600); setInterval(send, 1000);
</script>
"""


def scene(name, crew):
    html = preview.page('drift' if name == 'race' else 'roam', OUT / 'bg.png')
    html = html.split('<div style="position:fixed;inset:0;z-index:-1;', 1)
    html = html[0] + html[1].split('</div>', 1)[1]                     # no background: the film puts its own under it
    return html.replace('</body>', SEND.replace('__CREW__', json.dumps(crew)) + '</body>')


def main():
    chrome = shutil.which('google-chrome-stable') or shutil.which('google-chrome') or shutil.which('chromium')
    OUT.mkdir(parents=True, exist_ok=True)
    for name, crew in (('race', RACE), ('roam', ROAM)):
        f = OUT / f'widget-{name}.html'
        f.write_text(scene(name, crew))
        png = OUT / f'widget-{name}.png'
        subprocess.run([chrome, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1920,1080',
                        '--allow-file-access-from-files', '--virtual-time-budget=4000', '--default-background-color=00000000',
                        f'--screenshot={png}', f.as_uri()], check=True, capture_output=True, timeout=60)
        f.unlink()
        print(png)


if __name__ == '__main__':
    main()
