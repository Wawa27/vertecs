import { Vec3 } from "ts-gl-matrix";
import { Component } from "../core";

export type ParticleOptions = {
    startScale: number;
    endScale: number;
    /** Lifetime and initial age in milliseconds. */
    lifeTime: number;
    timeAlive: number;
    colors: Vec3[];
    /** Optional linear fade. The material must belong to this particle. */
    startOpacity?: number;
    endOpacity?: number;
} & (
    | {
          /** Legacy per-tick displacement, in parent space. */
          getDirection: () => Vec3;
          getVelocity?: never;
      }
    | {
          /** Initial velocity in parent-space units per second, sampled for each clone. */
          getVelocity: () => Vec3;
          getDirection?: never;
          /** Downward acceleration along -Y, in units per second squared. */
          gravity?: number;
          /** Exponential velocity decay rate, in inverse seconds. */
          drag?: number;
          /** Orient the local +Y axis along the velocity. Defaults to true for streaks. */
          alignToVelocity?: boolean;
          /** Stretch a unit-radius mesh behind its tip by this much travel time. */
          stretchMs?: number;
      }
);

export default class ParticleComponent extends Component {
    readonly #options: ParticleOptions;

    public readonly direction: Vec3;

    public readonly velocity?: Vec3;

    public readonly gravity: number;

    public readonly drag: number;

    public readonly alignToVelocity: boolean;

    public readonly stretchMs: number;

    public readonly startOpacity?: number;

    public readonly endOpacity?: number;

    public readonly startScale: number;

    public readonly endScale: number;

    public lifeTime: number;

    public readonly colors: Vec3[];

    public timeAlive: number;

    public constructor(options: ParticleOptions) {
        super();
        this.#options = { ...options };
        this.startScale = options.startScale;
        this.endScale = options.endScale;
        this.lifeTime = options.lifeTime;
        this.timeAlive = options.timeAlive;
        this.colors = options.colors;
        this.startOpacity = options.startOpacity;
        this.endOpacity = options.endOpacity;
        this.direction = options.getDirection?.() ?? new Vec3();
        const motion = options.getVelocity ? options : undefined;
        this.velocity = motion && Vec3.clone(motion.getVelocity());
        this.gravity = motion?.gravity ?? 0;
        this.drag = Math.max(0, motion?.drag ?? 0);
        this.stretchMs = Math.max(0, motion?.stretchMs ?? 0);
        this.alignToVelocity = motion?.alignToVelocity ?? this.stretchMs > 0;
    }

    public clone(): ParticleComponent {
        return new ParticleComponent({
            ...this.#options,
            lifeTime: this.lifeTime,
            timeAlive: 0,
        });
    }
}
