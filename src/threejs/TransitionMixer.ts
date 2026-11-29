import { AnimationAction, AnimationMixer } from "three";

/** Crossfade on the clip clock, including changes made halfway through a fade. */
export default class TransitionMixer extends AnimationMixer {
    readonly #ramps = new Map<AnimationAction, { from: number; to: number }>();

    readonly #held = new Set<AnimationAction>();

    #releasePose = false;

    #elapsed = 0;

    #duration = 0;

    public transitionTo(
        previous: AnimationAction[],
        next: AnimationAction[],
        startAt: number,
        duration: number,
        releasePose = false
    ): void {
        const participants = new Set([
            ...this.#ramps.keys(),
            ...previous,
            ...next,
        ]);
        next.forEach((action) => {
            if (this.#held.delete(action)) action.paused = false;
            // Keep the phase of a shared layer or a clip still fading out. Resetting
            // a visible action on a rapid reversal would pop even at the right weight.
            if (
                !previous.includes(action) &&
                !(this.#ramps.has(action) && action.getEffectiveWeight() > 0)
            ) {
                action.reset();
                action.time = startAt;
                action.setEffectiveTimeScale(1).setEffectiveWeight(0).play();
            }
        });
        this.#ramps.clear();
        this.#duration = duration;
        this.#releasePose = releasePose;
        this.#elapsed = 0;
        participants.forEach((action) => {
            const from = action.getEffectiveWeight();
            const to = next.includes(action) ? 1 : 0;
            // Hold every contributor to the displayed pose, even if the
            // interrupted clip was itself still fading in.
            if (releasePose && !to && from > 0 && !action.paused) {
                action.paused = true;
                this.#held.add(action);
            }
            action.setEffectiveWeight(from);
            if (from !== to) this.#ramps.set(action, { from, to });
            else if (!to) action.enabled = false;
        });
    }

    public override update(delta: number): this {
        if (this.#ramps.size) {
            this.#elapsed += Math.abs(delta * this.timeScale);
            const t = Math.min(1, this.#elapsed / this.#duration);
            const weight = this.#releasePose ? t * t * (3 - 2 * t) : t;
            this.#ramps.forEach(({ from, to }, action) => {
                action.setEffectiveWeight(from + (to - from) * weight);
                if (t === 1 && !to) {
                    action.enabled = false;
                    if (this.#held.delete(action)) action.paused = false;
                }
            });
            if (t === 1) this.#ramps.clear();
        }
        super.update(delta);
        return this;
    }

    public stopTransition(): void {
        this.#ramps.forEach((_, action) => action.stop());
        this.#ramps.clear();
        this.#held.clear();
    }
}
