# A candle light: tap the button for on and off, hold it to dim, blow at the microphone to put it out.
# Written along the advice in src/program.mjs. It was played in a simulated room with a button, speech, claps and breaths,
# and never ran on a real board.
import array
import math
import random
import time

import board
import digitalio
import pwmio

# ---- pins, named after their wires
TIP = board.D0    # Q1, 1 light
MIDDLE = board.D1    # Q2, 2 lights
LOW = board.D2    # Q3, 3 lights
RING = board.D3    # Q4, 6 lights
BUTTON = board.D4       # SW1 to GND, pressed = False
MIC_DATA = board.D7
MIC_CLK = board.D8

# ---- numbers to change
PWM_HZ = 2000           # Hz. Below 1000 a camera sees it flicker
GAMMA = 2.2             # the eye: larger makes the dim end darker
FLAME = ((0.78, 1.30, 0.10), (0.82, 0.62, 0.05), (0.84, 0.26, 0.0))    # tip, middle, low: calm brightness 0 to 1, how much it moves with the flame, s it comes later
SPRING_HZ = 3.0         # larger stands up again faster after a draft
SPRING_DAMPING = 0.42   # larger swings less. 1 does not swing at all
SHIMMER = 0.035         # the fast flutter of the tip. Larger is more restless
SHIMMER_HZ = 10.0       # larger flutters faster
DRAFT = (0.15, 0.65)    # how far a draft presses the flame down. Larger is deeper
GLOW = 0.55             # 0 to 1, glow of the wax. Larger is brighter
RING_TIME = 0.9         # s, larger follows the flame more slowly
DRAFT_EVERY = 3.5       # s between drafts on average. Larger is calmer
GROW_TIME = 0.25        # s, larger lights up more slowly
FADE_TIME = 0.12        # s, larger goes out more slowly
DIM_STEPS = (1.0, 0.75, 0.55, 0.4)     # brightness, one step for each HOLD_TIME
DEBOUNCE = 0.02         # s, larger ignores a worn button longer
HOLD_TIME = 0.6         # s, larger needs a longer hold
SAMPLE_RATE = 24000     # samples a second
BLOCK = 256             # samples, 0.011 s
PUFF_LEVEL = 700        # steps of rumble. Larger needs a harder breath
PUFF_OVER_ROOM = 6      # times the usual rumble of the room. Larger needs a harder breath in a noisy room
PUFF_SHARE = 0.5        # of all sound. Larger lets fewer other sounds through
PUFF_TIME = 0.17        # s, larger needs a longer breath
DEAF_TIME = 0.25        # s after the button, which clicks beside the microphone
SHOW_SOUND = False      # True prints what the microphone hears


class Ear:
    def __init__(self):
        self.block = array.array("H", [0] * BLOCK)
        self.rest = None         # where silence lies
        self.a = self.b = 0.0
        self.room = 50.0
        self.time = 0.0
        self.mic = None
        try:
            import audiobusio
            self.mic = audiobusio.PDMIn(MIC_CLK, MIC_DATA, sample_rate=SAMPLE_RATE, bit_depth=16)
        except Exception as error:
            print("no microphone:", error)

    def breath(self, dt):
        if self.mic is None:
            return False
        try:
            count = self.mic.record(self.block, BLOCK) // 16
        except Exception as error:
            print("the microphone stopped:", error)
            self.mic = None
            return False
        block, low, every, total = self.block, 0.0, 0.0, 0.0
        if count < 4 or max(block[:64]) == min(block[:64]):    # too few samples, or a dead microphone
            return False
        if self.rest is None:
            self.rest = sum(block[:64]) / 64
        for i in range(count):
            part = block[16 * i:16 * i + 16]
            x = sum(part) / 16
            total += x
            self.a += 0.73 * (x - self.rest - self.a)
            self.b += 0.73 * (self.a - self.b)
            low += self.b * self.b
            for v in part[::4]:
                every += (v - self.rest) * (v - self.rest)
        self.rest += (total / count - self.rest) * min(1.0, dt / 1.5)
        low /= count
        every = every / (4 * count) + 1
        rumble, share = math.sqrt(low), low / every
        if rumble > PUFF_LEVEL and rumble > PUFF_OVER_ROOM * self.room and share > PUFF_SHARE:
            self.time += dt
        else:
            self.time = max(0.0, self.time - dt)
            self.room += (min(rumble, 4 * self.room + 20) - self.room) * min(1.0, dt / 4)
        if SHOW_SOUND:
            print(int(rumble), int(self.room), round(share, 2), round(self.time, 2))
        return self.time >= PUFF_TIME


class Flame:
    def __init__(self):
        self.height, self.speed, self.drift, self.phase = 1.0, 0.0, 0.0, 0.0
        self.past = [1.0] * 20      # the last heights, the newest first

    def step(self, dt, push):
        """→ the brightness of tip, middle and low"""
        self.drift += -self.drift * dt / 1.8 + 0.08 * math.sqrt(dt) * (random.random() + random.random() - 1)
        w = 2 * math.pi * SPRING_HZ
        self.speed += ((1 + self.drift - 1.7 * push - self.height) * w * w - 2 * SPRING_DAMPING * w * self.speed) * dt
        self.height = min(1.3, max(0.1, self.height + self.speed * dt))
        self.past.insert(0, self.height)
        self.past.pop()
        self.phase += 2 * math.pi * (SHIMMER_HZ + 3 * (random.random() - 0.5)) * dt
        seen = []
        for calm, much, later in FLAME:
            height = self.past[min(19, int(later / dt + 0.5))]
            seen.append(min(1.0, max(0.08, calm * (1 + much * (height - 1 + SHIMMER * math.sin(self.phase - 9 * later))))))
        return seen


def shine(out, seen):
    out.duty_cycle = int(65535 * min(1.0, max(0.0, seen)) ** GAMMA)


lights = [pwmio.PWMOut(pin, frequency=PWM_HZ, duty_cycle=0) for pin in (TIP, MIDDLE, LOW)]
ring = pwmio.PWMOut(RING, frequency=PWM_HZ, duty_cycle=0)
button = digitalio.DigitalInOut(BUTTON)
button.switch_to_input(pull=digitalio.Pull.UP)
ear, flame = Ear(), Flame()

lit, level, glow, dim = True, 0.0, 0.0, 0
pressed, unsure, held, steps, quiet = False, 0.0, 0.0, 0, 1.0
draft, draft_left, next_draft = 0.0, 0.0, DRAFT_EVERY
last = time.monotonic_ns()

while True:
    now = time.monotonic_ns()
    dt = (now - last) / 1e9
    if dt < 0.008:
        time.sleep(0.01 - dt)
        continue
    last = now
    dt = min(dt, 0.05)

    # the button
    down = not button.value
    quiet = 0.0 if down or pressed else quiet + dt
    unsure = unsure + dt if down != pressed else 0.0
    if unsure >= DEBOUNCE:
        pressed, unsure = down, 0.0
        if pressed:
            held, steps = 0.0, 0
        elif steps == 0:
            lit = not lit
    elif pressed:
        held += dt
        if held >= HOLD_TIME * (steps + 1):
            steps += 1
            if lit:
                dim = (dim + 1) % len(DIM_STEPS)
            lit = True

    # the breath
    blown = ear.breath(dt)
    if quiet < DEAF_TIME or not lit:
        ear.time = 0.0
    elif blown:
        lit, ear.time = False, 0.0

    # the flame
    next_draft -= dt
    if next_draft <= 0:
        deep = random.random()
        draft = DRAFT[0] + (DRAFT[1] - DRAFT[0]) * deep * deep
        draft_left = random.uniform(0.05, 0.2)
        next_draft = random.uniform(0.4, 1.6) * DRAFT_EVERY
    draft_left -= dt
    level += ((1.0 if lit else 0.0) - level) * min(1.0, dt / (GROW_TIME if lit else FADE_TIME))
    if not lit and level < 0.01:
        level = 0.0
    seen = flame.step(dt, draft if draft_left > 0 else 0.0)
    for light, one in zip(lights, seen):
        shine(light, one * level * DIM_STEPS[dim])
    glow += (GLOW * sum(seen) / 3 * level * DIM_STEPS[dim] - glow) * min(1.0, dt / (RING_TIME if lit else 0.3))
    shine(ring, glow if glow > 0.01 else 0.0)
