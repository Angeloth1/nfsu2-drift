# Το video εγκατάστασης

Το video φτιάχνεται ολόκληρο από εδώ και βγαίνει ίδιο κάθε φορά. Η εικόνα και ο ήχος είναι δικά μας:
- ο δρόμος είναι ζωγραφισμένος στο `bg.html`
- η μουσική συντίθεται στο `music.js`
- οι οθόνες είναι η πραγματική επέκταση και το πραγματικό widget, χωρίς τίποτα από το παιχνίδι

Τα ονόματα και τα σκορ είναι φτιαχτά.

```sh
python3 tools/build.py --crew-server https://nfsu2-crew.nfsu2drift.workers.dev   # το zip της επέκτασης
node tools/tutorial/capture.js        # δρόμος, chrome://extensions, ρυθμίσεις (με τοπικό crew_server.py)
python3 tools/tutorial/game_scene.py  # το widget, σε αγώνα και σε free roam
node tools/tutorial/music.js dist/tutorial/music.wav
node tools/tutorial/render.js         # dist/tutorial/nfsu2-drift-install.mp4
```

`render.js --stills 12,25.5` βγάζει μόνο αυτές τις στιγμές, σε PNG στο `dist/tutorial/stills/`, για έλεγχο.

- `timeline.js`: οι σκηνές, πάνω στα μέτρα της μουσικής (128 BPM), και οι στιγμές με κλικ, πληκτρολόγηση και
  μεταβάσεις. Το διαβάζουν και η εικόνα και η μουσική, οπότε ό,τι αλλάζει εδώ αλλάζει και στα δύο.
- `film.html`: η σελίδα που ζωγραφίζει οποιαδήποτε στιγμή του video, με `render(t)`.
- `fonts/`: Fira Sans Extra Condensed, με την άδεια SIL Open Font License (`fonts/OFL.txt`).

Θέλει Node, Python 3, `google-chrome-stable` και `ffmpeg` με libx264.
