import numpy as np
import wave
import subprocess
import os
import json

SR = 44100
OUT_DIR = "/home/claude/social-app/public/audio/tracks"
os.makedirs(OUT_DIR, exist_ok=True)

NOTE = {}
_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
for octave in range(1, 7):
    for i, name in enumerate(_NAMES):
        freq = 440.0 * (2 ** ((octave - 4) + (i - 9) / 12))
        NOTE[f'{name}{octave}'] = freq

rng = np.random.default_rng(42)

def osc(freq, dur, wave_type='sine', vibrato=0.0, detune=0.0):
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    f = freq * (1 + detune)
    if vibrato:
        f = f + vibrato * np.sin(2 * np.pi * 5 * t)
    if wave_type == 'sine':
        return np.sin(2 * np.pi * f * t)
    if wave_type == 'triangle':
        return 2 * np.abs(2 * ((t * f) % 1) - 1) - 1
    if wave_type == 'square':
        return np.sign(np.sin(2 * np.pi * f * t))
    if wave_type == 'saw':
        return 2 * ((t * f) % 1) - 1
    if wave_type == 'piano':
        # a couple of harmonics with a fast-decaying envelope gives a
        # plucked/piano-ish timbre instead of a pure tone
        base = np.sin(2 * np.pi * f * t)
        h2 = 0.35 * np.sin(2 * np.pi * f * 2 * t)
        h3 = 0.15 * np.sin(2 * np.pi * f * 3 * t)
        decay = np.exp(-t * 3.5)
        return (base + h2 + h3) * decay
    return np.sin(2 * np.pi * f * t)

def envelope(n, attack=0.02, release=0.15):
    env = np.ones(n)
    a = min(int(SR * attack), n // 2)
    r = min(int(SR * release), n // 2)
    if a > 0:
        env[:a] = np.linspace(0, 1, a)
    if r > 0:
        env[-r:] = np.linspace(1, 0, r)
    return env

def chord(freqs, dur, wave_type='sine', gain=0.18, vibrato=0.0, detune_spread=0.0, attack=0.02, release=0.15):
    n = int(SR * dur)
    mix = np.zeros(n)
    for i, f in enumerate(freqs):
        d = 0 if not detune_spread else (i - (len(freqs) - 1) / 2) * detune_spread
        s = osc(f, dur, wave_type, vibrato, detune=d)
        mix[:len(s)] += s[:n]
    mix = mix / max(1, len(freqs)) * gain
    mix[:n] *= envelope(n, attack, release)
    return mix

# ---- Percussion (adds real rhythmic texture instead of pads-only loops) ----
def kick(dur=0.16, gain=0.9):
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    freq = 120 * np.exp(-t * 22) + 42
    phase = 2 * np.pi * np.cumsum(freq) / SR
    s = np.sin(phase)
    s *= np.exp(-t * 14)
    return s * gain

def snare(dur=0.14, gain=0.55):
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    noise = rng.uniform(-1, 1, n)
    tone = 0.4 * np.sin(2 * np.pi * 180 * t)
    s = (noise * 0.8 + tone) * np.exp(-t * 26)
    return s * gain

def hihat(dur=0.055, gain=0.28, open_=False):
    n = int(SR * dur)
    noise = rng.uniform(-1, 1, n)
    # crude high-pass: subtract a smoothed copy to bias toward high freq
    smooth = np.convolve(noise, np.ones(9) / 9, mode='same')
    hp = noise - smooth
    decay_rate = 10 if open_ else 34
    t = np.linspace(0, dur, n, endpoint=False)
    s = hp * np.exp(-t * decay_rate)
    return s * gain

def clap(dur=0.12, gain=0.4):
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    noise = rng.uniform(-1, 1, n)
    env = np.exp(-t * 18) + 0.5 * np.exp(-np.abs(t - 0.02) * 40)
    return noise * env * gain

def place(buf, sound, start_time):
    i = int(start_time * SR)
    n = len(sound)
    if i >= len(buf):
        return
    end = min(i + n, len(buf))
    buf[i:end] += sound[: end - i]

def build_beat(total_dur, bpm, pattern):
    """pattern: dict of 'kick'/'snare'/'hat'/'ohat'/'clap' -> list of beat-fractions
    (0..bars*4) at which to trigger, repeated to fill total_dur."""
    buf = np.zeros(int(SR * total_dur) + SR)
    beat_dur = 60.0 / bpm
    bar_dur = beat_dur * 4
    bars = int(np.ceil(total_dur / bar_dur)) + 1
    for bar in range(bars):
        bar_start = bar * bar_dur
        for beat_pos in pattern.get('kick', []):
            place(buf, kick(), bar_start + beat_pos * beat_dur)
        for beat_pos in pattern.get('snare', []):
            place(buf, snare(), bar_start + beat_pos * beat_dur)
        for beat_pos in pattern.get('clap', []):
            place(buf, clap(), bar_start + beat_pos * beat_dur)
        for beat_pos in pattern.get('hat', []):
            place(buf, hihat(open_=False), bar_start + beat_pos * beat_dur)
        for beat_pos in pattern.get('ohat', []):
            place(buf, hihat(open_=True, gain=0.22), bar_start + beat_pos * beat_dur)
    return buf[: int(SR * total_dur)]

def build_harmony(chords, note_dur, wave_type, bass_notes=None, gain=0.2, vibrato=0.0,
                   repeats=2, arpeggio=False, detune_spread=0.0, attack=0.02, release=0.15):
    segments = []
    for _ in range(repeats):
        for i, ch in enumerate(chords):
            if arpeggio:
                sub_dur = note_dur / len(ch)
                for f in ch:
                    segments.append(chord([f], sub_dur, wave_type, gain=gain, vibrato=vibrato,
                                           attack=0.005, release=sub_dur * 0.3))
            else:
                seg = chord(ch, note_dur, wave_type, gain=gain, vibrato=vibrato,
                            detune_spread=detune_spread, attack=attack, release=release)
                if bass_notes:
                    bass = chord([bass_notes[i % len(bass_notes)]], note_dur, 'triangle', gain=gain * 0.55,
                                 attack=attack, release=release)
                    L = min(len(seg), len(bass))
                    seg = seg[:L] + bass[:L]
                segments.append(seg)
    return np.concatenate(segments)

def mix_and_save(slug, layers, title, artist, mood, color):
    n = max(len(l) for l in layers)
    track = np.zeros(n)
    for l in layers:
        track[: len(l)] += l
    fade = int(SR * 0.5)
    if len(track) > fade * 2:
        track[:fade] *= np.linspace(0, 1, fade)
        track[-fade:] *= np.linspace(1, 0, fade)
    peak = np.max(np.abs(track))
    if peak > 0:
        track = track / peak * 0.88
    wav_path = f"{OUT_DIR}/{slug}.wav"
    mp3_path = f"{OUT_DIR}/{slug}.mp3"
    ints = (np.clip(track, -1, 1) * 32767).astype(np.int16)
    with wave.open(wav_path, 'w') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes(ints.tobytes())
    subprocess.run(['ffmpeg', '-y', '-i', wav_path, '-codec:a', 'libmp3lame', '-b:a', '128k', mp3_path],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.remove(wav_path)
    dur = round(len(track) / SR, 1)
    print(f"{slug}: {dur}s")
    return {'id': slug, 'title': title, 'artist': artist, 'mood': mood, 'color': color,
            'url': f'/audio/tracks/{slug}.mp3', 'duration': int(round(dur))}

CATALOG = []

def add(slug, title, artist, mood, color, chords, note_dur, wave_type, *, bpm=None, beat=None,
        bass_notes=None, gain=0.2, vibrato=0.0, repeats=2, arpeggio=False, detune_spread=0.0,
        attack=0.02, release=0.15, beat_gain=1.0):
    harmony = build_harmony(chords, note_dur, wave_type, bass_notes, gain, vibrato, repeats,
                             arpeggio, detune_spread, attack, release)
    layers = [harmony]
    if bpm and beat:
        beat_track = build_beat(len(harmony) / SR, bpm, beat) * beat_gain
        layers.append(beat_track)
    entry = mix_and_save(slug, layers, title, artist, mood, color)
    CATALOG.append(entry)

FOURFLOOR = {'kick': [0, 1, 2, 3], 'hat': [0.5, 1.5, 2.5, 3.5], 'clap': [1, 3]}
BOOMBAP = {'kick': [0, 1.75, 2.5], 'snare': [1, 3], 'hat': [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]}
TRAPHAT = {'kick': [0, 1.5, 2.75], 'snare': [1, 3], 'hat': [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75], 'ohat': [3.75]}
REGGAETON = {'kick': [0, 1.75], 'snare': [1, 1.25, 2.75, 3], 'hat': [0.5, 1.5, 2.5, 3.5]}
FUNK = {'kick': [0, 0.75, 2, 2.75], 'snare': [1, 3], 'hat': [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]}
LOFI_SWING = {'kick': [0, 2.25], 'snare': [1, 3], 'hat': [0, 1, 2, 3]}
BALLROOM = {'kick': [0, 2], 'snare': [1, 3], 'hat': [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]}
SPARSE = {'kick': [0], 'hat': [1.5, 3.5]}

N = NOTE

# 1
add('drift', 'Drift', 'Late Static', 'Ambient', '#241a52',
    [[N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['C3'], N['E3'], N['G3']], [N['G3'], N['B3'], N['D4']]],
    note_dur=2.6, wave_type='sine', bass_notes=[N['A2'], N['F2'], N['C2'], N['G2']], gain=0.22, repeats=2, release=1.2)

# 2
add('late-orbit', 'Late Orbit', 'Corridor Lights', 'Lo-fi Chill', '#1d2f4a',
    [[N['D3'], N['F3'], N['A3']], [N['Bb3'], N['D4'], N['F4']], [N['G3'], N['Bb3'], N['D4']], [N['A3'], N['C4'], N['E4']]],
    note_dur=1.8, wave_type='triangle', bpm=78, beat=LOFI_SWING, beat_gain=0.5,
    bass_notes=[N['D2'], N['Bb2'], N['G2'], N['A2']], gain=0.2, repeats=3)

# 3
add('pulse-wave', 'Pulse Wave', 'Nightcast', 'Electronic', '#0f3d3a',
    [[N['C4'], N['E4'], N['G4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=1.4, wave_type='square', gain=0.09, repeats=3, arpeggio=True,
    bpm=124, beat=FOURFLOOR, beat_gain=0.85)

# 4
add('golden-hour', 'Golden Hour', 'Amber Field', 'Acoustic Warmth', '#4a3418',
    [[N['E3'], N['G3'], N['B3']], [N['C3'], N['E3'], N['G3']], [N['A2'], N['C3'], N['E3']], [N['F2'], N['A2'], N['C3']]],
    note_dur=2.2, wave_type='triangle', bass_notes=[N['E2'], N['C2'], N['A2'], N['F2']], gain=0.24, repeats=2, release=1.0)

# 5
add('nova', 'Nova', 'Retro Circuit', 'Retro Synth', '#4a1a3a',
    [[N['A3'], N['C4'], N['E4']], [N['E3'], N['G3'], N['B3']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=1.6, wave_type='saw', gain=0.09, vibrato=2.5, repeats=3, bpm=118, beat=FOURFLOOR, beat_gain=0.6)

# 6
add('quiet-orbit', 'Quiet Orbit', 'Paper Moon', 'Soft Plucked', '#2a2a4a',
    [[N['C4']], [N['E4']], [N['G3']], [N['B3']], [N['A3']], [N['C4']], [N['F3']], [N['A3']]],
    note_dur=0.9, wave_type='piano', gain=0.32, repeats=2, release=0.5)

# 7
add('meteor-shower', 'Meteor Shower', 'Skyburst', 'Upbeat', '#4a2418',
    [[N['G3'], N['B3'], N['D4']], [N['C4'], N['E4'], N['G4']], [N['A3'], N['C4'], N['E4']], [N['D4'], N['F4'], N['A4']]],
    note_dur=1.1, wave_type='triangle', gain=0.2, repeats=3, bpm=132, beat=FOURFLOOR, beat_gain=0.75)

# 8
add('stardust', 'Stardust', 'Halo Drift', 'Dreamy', '#2f1a4a',
    [[N['D4'], N['F4'], N['A4']], [N['Bb3'], N['D4'], N['F4']], [N['G3'], N['Bb3'], N['D4']], [N['C4'], N['E4'], N['G4']]],
    note_dur=2.4, wave_type='sine', vibrato=1.2, gain=0.2, repeats=2, release=1.3)

# ---- New: Pop / feel-good ----
add('sunroof', 'Sunroof', 'Halo Drift', 'Feel-Good Pop', '#3a2f0f',
    [[N['C4'], N['E4'], N['G4']], [N['G3'], N['B3'], N['D4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']]],
    note_dur=1.0, wave_type='piano', gain=0.28, repeats=3, bpm=112, beat=FOURFLOOR, beat_gain=0.7,
    bass_notes=[N['C3'], N['G2'], N['A2'], N['F2']])

add('confetti', 'Confetti', 'Skyburst', 'Feel-Good Pop', '#4a2f0f',
    [[N['D4'], N['Gb4'], N['A4']], [N['A3'], N['C4'], N['E4']], [N['Bb3'], N['D4'], N['F4']], [N['C4'], N['E4'], N['G4']]],
    note_dur=0.95, wave_type='triangle', gain=0.26, repeats=3, bpm=118, beat=FOURFLOOR, beat_gain=0.7)

add('afterglow', 'Afterglow', 'Amber Field', 'Feel-Good Pop', '#4a3a10',
    [[N['E4'], N['G4'], N['B4']], [N['C4'], N['E4'], N['G4']], [N['A3'], N['C4'], N['E4']], [N['D4'], N['F4'], N['A4']]],
    note_dur=1.0, wave_type='piano', gain=0.26, repeats=3, bpm=104, beat=BALLROOM, beat_gain=0.55)

# ---- Hip-hop / boom-bap ----
add('backpack', 'Backpack', 'Nightcast', 'Hip-Hop', '#2a1f10',
    [[N['D3'], N['F3'], N['A3']], [N['Bb2'], N['D3'], N['F3']], [N['G2'], N['Bb2'], N['D3']], [N['A2'], N['C3'], N['E3']]],
    note_dur=1.6, wave_type='piano', gain=0.24, repeats=3, bpm=90, beat=BOOMBAP, beat_gain=0.9,
    bass_notes=[N['D2'], N['Bb1'], N['G1'], N['A1']])

add('concrete-bloom', 'Concrete Bloom', 'Corridor Lights', 'Hip-Hop', '#1f1f2a',
    [[N['E3'], N['G3'], N['B3']], [N['C3'], N['E3'], N['G3']], [N['A2'], N['C3'], N['E3']], [N['D3'], N['F3'], N['A3']]],
    note_dur=1.5, wave_type='saw', gain=0.09, repeats=3, bpm=86, beat=BOOMBAP, beat_gain=0.9)

add('trapdoor', 'Trapdoor', 'Nightcast', 'Trap', '#180f24',
    [[N['F3'], N['Ab3'], N['C4']], [N['Db3'], N['F3'], N['Ab3']], [N['Bb2'], N['Db3'], N['F3']], [N['Eb3'], N['G3'], N['Bb3']]],
    note_dur=1.9, wave_type='saw', gain=0.08, repeats=2, bpm=140, beat=TRAPHAT, beat_gain=0.85,
    bass_notes=[N['F2'], N['Db2'], N['Bb1'], N['Eb2']])

add('night-shift', 'Night Shift', 'Nightcast', 'Trap Soul', '#160f1a',
    [[N['C3'], N['Eb3'], N['G3']], [N['Ab2'], N['C3'], N['Eb3']], [N['F2'], N['Ab2'], N['C3']], [N['G2'], N['Bb2'], N['D3']]],
    note_dur=1.7, wave_type='sine', gain=0.22, repeats=2, bpm=136, beat=TRAPHAT, beat_gain=0.7)

# ---- EDM / dance ----
add('daybreak-drop', 'Daybreak Drop', 'Skyburst', 'EDM', '#0f2a3a',
    [[N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['C4'], N['E4'], N['G4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=0.5, wave_type='saw', gain=0.11, repeats=6, arpeggio=True, bpm=128, beat=FOURFLOOR, beat_gain=0.95)

add('neon-parade', 'Neon Parade', 'Retro Circuit', 'EDM', '#0f1a3a',
    [[N['E4'], N['G4'], N['B4']], [N['C4'], N['E4'], N['G4']], [N['D4'], N['Gb4'], N['A4']], [N['B3'], N['D4'], N['Gb4']]],
    note_dur=0.45, wave_type='square', gain=0.09, repeats=6, arpeggio=True, bpm=130, beat=FOURFLOOR, beat_gain=0.95)

add('overdrive', 'Overdrive', 'Nightcast', 'Big Room', '#1a0f3a',
    [[N['D4'], N['F4'], N['A4']], [N['Bb3'], N['D4'], N['F4']], [N['G3'], N['Bb3'], N['D4']], [N['A3'], N['C4'], N['E4']]],
    note_dur=1.0, wave_type='saw', gain=0.14, vibrato=3.0, repeats=3, bpm=126, beat=FOURFLOOR, beat_gain=1.0)

# ---- Reggaeton / Latin ----
add('costa-nights', 'Costa Nights', 'Amber Field', 'Reggaeton', '#3a1f0f',
    [[N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']], [N['C4'], N['E4'], N['G4']]],
    note_dur=1.7, wave_type='piano', gain=0.24, repeats=3, bpm=95, beat=REGGAETON, beat_gain=0.85)

add('havana-heat', 'Havana Heat', 'Skyburst', 'Latin Pop', '#3a0f1f',
    [[N['D4'], N['Gb4'], N['A4']], [N['A3'], N['Db4'], N['E4']], [N['G3'], N['B3'], N['D4']], [N['C4'], N['E4'], N['G4']]],
    note_dur=1.5, wave_type='triangle', gain=0.24, repeats=3, bpm=98, beat=REGGAETON, beat_gain=0.8)

# ---- Funk / soul ----
add('groove-street', 'Groove Street', 'Corridor Lights', 'Funk', '#3a2a0f',
    [[N['E3'], N['G3'], N['B3']], [N['A2'], N['C3'], N['E3']], [N['D3'], N['Gb3'], N['A3']], [N['G2'], N['B2'], N['D3']]],
    note_dur=1.3, wave_type='square', gain=0.1, repeats=3, bpm=108, beat=FUNK, beat_gain=0.85)

add('velvet-line', 'Velvet Line', 'Amber Field', 'Soul', '#3a1a2a',
    [[N['F3'], N['A3'], N['C4']], [N['Bb2'], N['D3'], N['F3']], [N['G2'], N['Bb2'], N['D3']], [N['C3'], N['E3'], N['G3']]],
    note_dur=1.8, wave_type='piano', gain=0.26, repeats=2, bpm=88, beat=BOOMBAP, beat_gain=0.5)

# ---- Emotional / sad / piano ballad ----
add('empty-platform', 'Empty Platform', 'Paper Moon', 'Sad / Emotional', '#1a1a2a',
    [[N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['D3'], N['F3'], N['A3']], [N['E3'], N['G3'], N['B3']]],
    note_dur=2.3, wave_type='piano', gain=0.26, repeats=2, release=1.1)

add('rain-window', 'Rain on the Window', 'Paper Moon', 'Sad / Emotional', '#141428',
    [[N['D4'], N['F4'], N['A4']], [N['Bb3'], N['D4'], N['F4']], [N['G3'], N['Bb3'], N['D4']], [N['A3'], N['C4'], N['Eb4']]],
    note_dur=2.6, wave_type='sine', vibrato=0.8, gain=0.2, repeats=2, release=1.5)

add('letters-unsent', 'Letters Unsent', 'Halo Drift', 'Piano Ballad', '#1a1420',
    [[N['C4']], [N['E4']], [N['G3']], [N['A3']], [N['F3']], [N['A3']], [N['G3']], [N['B3']]],
    note_dur=1.6, wave_type='piano', gain=0.3, repeats=2, release=0.9)

# ---- Cinematic / orchestral-ish ----
add('ascension', 'Ascension', 'Skyburst', 'Cinematic', '#2a0f1a',
    [[N['C3'], N['E3'], N['G3'], N['C4']], [N['A2'], N['C3'], N['E3'], N['A3']], [N['F2'], N['A2'], N['C3'], N['F3']], [N['G2'], N['B2'], N['D3'], N['G3']]],
    note_dur=2.8, wave_type='sine', detune_spread=0.006, gain=0.2, repeats=2, release=1.6, bpm=70, beat=SPARSE, beat_gain=0.6)

add('the-signal', 'The Signal', 'Nightcast', 'Cinematic', '#0f1a2a',
    [[N['D3'], N['F3'], N['A3'], N['D4']], [N['Bb2'], N['D3'], N['F3'], N['Bb3']], [N['G2'], N['Bb2'], N['D3'], N['G3']], [N['A2'], N['C3'], N['E3'], N['A3']]],
    note_dur=2.4, wave_type='saw', gain=0.07, detune_spread=0.004, repeats=2, release=1.4, bpm=76, beat=SPARSE, beat_gain=0.5)

# ---- Chill / lo-fi study ----
add('study-desk', 'Study Desk', 'Corridor Lights', 'Lo-fi Chill', '#233a2a',
    [[N['F3'], N['A3'], N['C4']], [N['C3'], N['E3'], N['G3']], [N['D3'], N['F3'], N['A3']], [N['G3'], N['Bb3'], N['D4']]],
    note_dur=1.9, wave_type='piano', gain=0.24, repeats=3, bpm=74, beat=LOFI_SWING, beat_gain=0.45)

add('rooftop-tea', 'Rooftop Tea', 'Paper Moon', 'Lo-fi Chill', '#2a3a33',
    [[N['A3'], N['C4'], N['E4']], [N['E3'], N['G3'], N['B3']], [N['F3'], N['A3'], N['C4']], [N['D3'], N['F3'], N['A3']]],
    note_dur=2.0, wave_type='triangle', gain=0.22, repeats=3, bpm=70, beat=LOFI_SWING, beat_gain=0.4)

# ---- Workout / high energy ----
add('redline', 'Redline', 'Skyburst', 'Workout', '#3a0f0f',
    [[N['E3'], N['G3'], N['B3']], [N['C3'], N['E3'], N['G3']], [N['D3'], N['F3'], N['A3']], [N['A2'], N['C3'], N['E3']]],
    note_dur=0.6, wave_type='square', gain=0.1, repeats=6, bpm=150, beat=FOURFLOOR, beat_gain=1.0)

add('sprint-set', 'Sprint Set', 'Nightcast', 'Workout', '#3a1f0f',
    [[N['G3'], N['B3'], N['D4']], [N['D3'], N['Gb3'], N['A3']], [N['E3'], N['Ab3'], N['B3']], [N['C3'], N['E3'], N['G3']]],
    note_dur=0.55, wave_type='saw', gain=0.09, repeats=6, bpm=145, beat=FOURFLOOR, beat_gain=0.95)

# ---- Acoustic / folk / romantic ----
add('porch-light', 'Porch Light', 'Amber Field', 'Acoustic Warmth', '#4a3a22',
    [[N['G3'], N['B3'], N['D4']], [N['D3'], N['Gb3'], N['A3']], [N['C3'], N['E3'], N['G3']], [N['A2'], N['C3'], N['E3']]],
    note_dur=2.0, wave_type='triangle', gain=0.25, repeats=2, bpm=92, beat=SPARSE, beat_gain=0.35)

add('first-snow', 'First Snow', 'Paper Moon', 'Romantic', '#3a2244',
    [[N['F3'], N['A3'], N['C4']], [N['Bb2'], N['D3'], N['F3']], [N['C3'], N['E3'], N['G3']], [N['A2'], N['C3'], N['E3']]],
    note_dur=2.4, wave_type='piano', gain=0.28, repeats=2, release=1.2)

add('slow-dance', 'Slow Dance', 'Halo Drift', 'Romantic', '#442a3a',
    [[N['C4'], N['E4'], N['G4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=2.2, wave_type='sine', vibrato=1.0, gain=0.22, repeats=2, bpm=80, beat=BALLROOM, beat_gain=0.35, release=1.0)

# ---- Synthwave / retro ----
add('midnight-drive', 'Midnight Drive', 'Retro Circuit', 'Synthwave', '#0f0f3a',
    [[N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['C4'], N['E4'], N['G4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=0.8, wave_type='saw', gain=0.11, vibrato=1.8, repeats=4, bpm=100, beat=FOURFLOOR, beat_gain=0.8)

add('arcade-heart', 'Arcade Heart', 'Retro Circuit', 'Synthwave', '#1a0f3a',
    [[N['E4'], N['G4'], N['B4']], [N['C4'], N['E4'], N['G4']], [N['D4'], N['F4'], N['A4']], [N['B3'], N['D4'], N['F4']]],
    note_dur=0.7, wave_type='square', gain=0.08, repeats=4, bpm=105, beat=FOURFLOOR, beat_gain=0.8)

# ---- Jazz-ish / lounge ----
add('blue-note-cafe', 'Blue Note Cafe', 'Corridor Lights', 'Jazzy Lounge', '#3a2a1a',
    [[N['D3'], N['F3'], N['A3'], N['C4']], [N['G2'], N['B2'], N['D3'], N['F3']], [N['C3'], N['E3'], N['G3'], N['B3']], [N['A2'], N['C3'], N['E3'], N['G3']]],
    note_dur=1.9, wave_type='piano', gain=0.24, repeats=2, bpm=96, beat=LOFI_SWING, beat_gain=0.4)

# ---- Cheerful / kids-safe upbeat (explicitly NOT the "kindergarten" complaint —
# a genuinely bright, well-produced upbeat cue rather than a thin single tone) ----
add('bright-side', 'Bright Side', 'Skyburst', 'Cheerful', '#4a4a0f',
    [[N['C4'], N['E4'], N['G4']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']], [N['C4'], N['E4'], N['G4']]],
    note_dur=0.9, wave_type='triangle', gain=0.26, repeats=3, bpm=116, beat=FOURFLOOR, beat_gain=0.7)

# ---- Round 2: more genres, more fictional artists (still no internet
# access in this sandbox — verified even a free/open catalog API is
# unreachable — so this stays an originally-composed instrumental library,
# never real commercial tracks mislabeled with real artist names) ----
HALFTIME = {'kick': [0, 2.5], 'snare': [1.5, 3], 'hat': [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], 'ohat': [3.5]}

# ---- Dance-pop ----
add('electric-bloom', 'Electric Bloom', 'Neon Tide', 'Dance Pop', '#4a0f3a',
    [[N['C4'], N['E4'], N['G4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']], [N['G3'], N['B3'], N['D4']]],
    note_dur=0.75, wave_type='saw', gain=0.1, vibrato=0.6, repeats=4, bpm=124, beat=FOURFLOOR, beat_gain=0.9)

add('sugar-rush', 'Sugar Rush', 'Neon Tide', 'Dance Pop', '#4a1f0f',
    [[N['D4'], N['Gb4'], N['A4']], [N['B3'], N['D4'], N['Gb4']], [N['G3'], N['B3'], N['D4']], [N['A3'], N['Db4'], N['E4']]],
    note_dur=0.7, wave_type='square', gain=0.09, repeats=4, bpm=128, beat=FOURFLOOR, beat_gain=0.85)

# ---- R&B / smooth ----
add('slow-burn', 'Slow Burn', 'Velvet Horizon', 'R&B', '#2a0f2a',
    [[N['F3'], N['A3'], N['C4'], N['E4']], [N['D3'], N['F3'], N['A3'], N['C4']], [N['Bb2'], N['D3'], N['F3'], N['A3']], [N['C3'], N['E3'], N['G3'], N['Bb3']]],
    note_dur=1.7, wave_type='piano', gain=0.24, repeats=2, bpm=86, beat=BOOMBAP, beat_gain=0.45)

add('floating', 'Floating', 'Velvet Horizon', 'Chillstep', '#0f1f2a',
    [[N['A3'], N['C4'], N['E4']], [N['E3'], N['G3'], N['B3']], [N['F3'], N['A3'], N['C4']], [N['D3'], N['F3'], N['A3']]],
    note_dur=2.4, wave_type='sine', vibrato=0.5, gain=0.2, repeats=2, bpm=68, beat=SPARSE, beat_gain=0.4, release=1.3)

# ---- EDM anthem ----
add('skyline-rush', 'Skyline Rush', 'Solar Youth', 'EDM Anthem', '#1f0f4a',
    [[N['E3'], N['G3'], N['B3'], N['E4']], [N['C3'], N['E3'], N['G3'], N['C4']], [N['A2'], N['C3'], N['E3'], N['A3']], [N['B2'], N['D3'], N['Gb3'], N['B3']]],
    note_dur=0.6, wave_type='saw', gain=0.1, detune_spread=0.004, repeats=5, bpm=130, beat=FOURFLOOR, beat_gain=1.0)

add('rise-up', 'Rise Up', 'Solar Youth', 'Uplifting', '#3a3a0f',
    [[N['C4'], N['E4'], N['G4']], [N['G3'], N['B3'], N['D4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']]],
    note_dur=1.1, wave_type='triangle', gain=0.24, repeats=3, bpm=118, beat=FOURFLOOR, beat_gain=0.6)

# ---- Dark trap / drill ----
add('concrete-storm', 'Concrete Storm', 'Static Bloom', 'Dark Trap', '#1a0505',
    [[N['D3'], N['F3'], N['A3']], [N['Bb2'], N['D3'], N['F3']], [N['G2'], N['Bb2'], N['D3']], [N['A2'], N['C3'], N['E3']]],
    note_dur=1.2, wave_type='square', gain=0.09, repeats=3, bpm=140, beat=TRAPHAT, beat_gain=0.95)

add('bass-drop', 'Bass Drop', 'Static Bloom', 'Dubstep', '#0a1a0a',
    [[N['E3'], N['G3'], N['B3']], [N['C3'], N['E3'], N['G3']], [N['D3'], N['F3'], N['A3']], [N['B2'], N['D3'], N['Gb3']]],
    note_dur=1.0, wave_type='saw', gain=0.08, detune_spread=0.005, repeats=4, bpm=140, beat=HALFTIME, beat_gain=1.0)

# ---- House / techno ----
add('after-hours', 'After Hours', 'Glass Parade', 'House', '#0f2a1f',
    [[N['F3'], N['A3'], N['C4']], [N['C3'], N['E3'], N['G3']], [N['G3'], N['B3'], N['D4']], [N['A3'], N['C4'], N['E4']]],
    note_dur=0.5, wave_type='square', gain=0.09, repeats=6, bpm=124, beat=FOURFLOOR, beat_gain=0.85)

add('underground', 'Underground', 'Echo Valley', 'Techno', '#151515',
    [[N['A2'], N['C3'], N['E3']], [N['A2'], N['C3'], N['E3']], [N['F2'], N['Ab2'], N['C3']], [N['G2'], N['Bb2'], N['D3']]],
    note_dur=0.45, wave_type='saw', gain=0.07, repeats=7, bpm=132, beat=FOURFLOOR, beat_gain=0.9)

# ---- Acoustic / indie folk / country ----
add('wildflower-road', 'Wildflower Road', 'Echo Valley', 'Indie Folk', '#2a3a1a',
    [[N['G3'], N['B3'], N['D4']], [N['D3'], N['Gb3'], N['A3']], [N['E3'], N['G3'], N['B3']], [N['C3'], N['E3'], N['G3']]],
    note_dur=1.8, wave_type='triangle', gain=0.24, repeats=2, bpm=98, beat=SPARSE, beat_gain=0.3)

add('dirt-road-home', 'Dirt Road Home', 'Glass Parade', 'Country Acoustic', '#3a2a10',
    [[N['C4'], N['E4'], N['G4']], [N['G3'], N['B3'], N['D4']], [N['A3'], N['C4'], N['E4']], [N['F3'], N['A3'], N['C4']]],
    note_dur=1.6, wave_type='triangle', gain=0.26, repeats=3, bpm=104, beat=BOOMBAP, beat_gain=0.3)

with open('/tmp/claude-0/-home-claude/661d923c-b18b-5291-b3c3-c4f5cf35cb2d/scratchpad/catalog.json', 'w') as f:
    json.dump(CATALOG, f, indent=2)

print(f"\nTotal tracks: {len(CATALOG)}")
