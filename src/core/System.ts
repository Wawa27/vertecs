import type { ComponentClass } from "./Component";
import Component from "./Component";
import Entity from "./Entity";
import type EcsManager from "./EcsManager";

type SystemConstructor<T extends Component[]> = new (
    ...args: any[]
) => System<T>;

type ComponentFilter<T extends (Component | undefined)[]> = ComponentClass<
    NonNullable<T[number]>
>[];

export const DEFAULT_SERVER_TPS = 60;
const EPSILON_MS = 1e-6;

// Keep fractional time between ticks, but discard backlog after a stall.
export function tickAnchor(
    previous: number | undefined,
    period: number,
    now: number
): number {
    if (previous === undefined) return now;
    const due = previous + period;
    return now + EPSILON_MS >= due + period ? now : due;
}

/**
 * A system loops over all entities and uses the components of the entities to perform logic.
 */
export default abstract class System<T extends (Component | undefined)[] = []> {
    protected ecsManager?: EcsManager;

    #hasStarted: boolean;

    public readonly filter: ComponentFilter<T>;

    /** Optional slots follow required slots in declaration order. */
    public readonly optionalFilter: ComponentFilter<T>;

    #lastUpdateTime: number;

    #tps: number;

    #loopTime: number;

    $dependencies: SystemConstructor<Component[]>[];

    /** Run after these systems when they can run this tick, without waiting for them. */
    $runAfter: SystemConstructor<Component[]>[] = [];

    #sleepUntil = 0;

    // A 40 TPS system on a 60 TPS clock can execute after its scheduled
    // tick. Preserve the cadence until a rate change starts a new period.
    #executedTick?: number;

    #scheduledTick?: number;

    /**
     * Create a new system with the given component group filter and the given tps
     */
    protected constructor(
        filter:
            | ComponentFilter<T>
            | {
                  required: ComponentFilter<T>;
                  optional: ComponentFilter<T>;
              },
        tps?: number,
        dependencies?: SystemConstructor<Component[]>[]
    ) {
        // A legacy filter doubles as the group's lookup key. Optional queries
        // need separate groups even when they share a required array.
        this.filter = Array.isArray(filter) ? filter : [...filter.required];
        this.optionalFilter = Array.isArray(filter) ? [] : [...filter.optional];
        this.#lastUpdateTime = -1;
        this.#tps =
            tps ??
            (typeof requestAnimationFrame === "undefined"
                ? DEFAULT_SERVER_TPS
                : 144);
        this.#hasStarted = false;
        this.#loopTime = 0;
        this.$dependencies = dependencies ?? [];
    }

    /**
     * Called every frame, you should not call this method directly but instead use the {@see onLoop} method
     */
    public loop(components: T[], entities: Entity[]): void {
        const startLoopTime = performance.now();
        if (startLoopTime < this.#sleepUntil) return;
        const tick = this.ecsManager?.tickTime;
        if (tick !== undefined) {
            this.#executedTick = tick;
            const period = 1000 / this.#tps;
            this.#scheduledTick = tickAnchor(this.#scheduledTick, period, tick);
        }
        this.onLoop(components, entities, startLoopTime - this.#lastUpdateTime);
        this.#lastUpdateTime = performance.now();
        this.#loopTime = this.#lastUpdateTime - startLoopTime;
    }

    public async start(ecsManager: EcsManager): Promise<void> {
        this.ecsManager = ecsManager;
        this.#hasStarted = true;
        this.#executedTick = undefined;
        this.#scheduledTick = undefined;
        await this.onStart();
    }

    public async stop(): Promise<void> {
        this.#hasStarted = false;
        await this.onStop();
    }

    public sleep(milliseconds: number): void {
        this.#sleepUntil = performance.now() + milliseconds;
    }

    /**
     * Called when the system is added to an ecs manager
     * @param ecsManager
     */
    public onAddedToEcsManager(ecsManager: EcsManager): void {}

    /**
     * Called when the system is added to an ecs manager
     */
    public async initialize(): Promise<void> {}

    /**
     * Called when the system is ready to start
     */
    public async onStart(): Promise<void> {}

    /**
     * Called when the system is stopped
     */
    public async onStop(): Promise<void> {}

    /**
     * Called whenever an entity becomes eligible to a system
     * An entity becomes eligible when a component is added to an entity making it eligible to a group,
     * or when a new system is added and an entity was already eligible to the new system's group
     */
    public onEntityEligible(entity: Entity, components: T): void {}

    /**
     * Called when an entity becomes ineligible to a system, and before it is removed from the system
     */
    public onEntityNoLongerEligible(entity: Entity, components: T): void {}

    /**
     * Return true if enough time has passed since the last update, false otherwise
     */
    public hasEnoughTimePassed(): boolean {
        const tick = this.ecsManager?.tickTime;
        const previous =
            tick === undefined ? this.#lastUpdateTime : this.#scheduledTick;
        if (previous === undefined || previous === -1) return true;
        const now = tick === undefined ? performance.now() : tick + EPSILON_MS;
        return now - previous >= 1000 / this.#tps;
    }

    /**
     * Called every frame
     * @param components
     * @param entities
     * @param deltaTime The time since the last loop in milliseconds
     */
    protected abstract onLoop(
        components: T[],
        entities: Entity[],
        deltaTime: number
    ): void;

    public get dependencies(): SystemConstructor<Component[]>[] {
        return this.$dependencies;
    }

    public get runAfter(): SystemConstructor<Component[]>[] {
        return this.$runAfter;
    }

    public get lastUpdateTime(): number {
        return this.#lastUpdateTime;
    }

    public set lastUpdateTime(value: number) {
        this.#lastUpdateTime = value;
        this.#executedTick = value < 0 ? undefined : value;
        this.#scheduledTick = this.#executedTick;
    }

    public get loopTime(): number {
        return this.#loopTime;
    }

    public get tps(): number {
        return this.#tps;
    }

    public set tps(value: number) {
        if (this.#tps === value) return;
        this.#tps = value;
        this.#scheduledTick = this.#executedTick;
        this.ecsManager?.refreshTickRate();
    }

    public get hasStarted(): boolean {
        return this.#hasStarted;
    }

    public set hasStarted(value: boolean) {
        this.#hasStarted = value;
    }
}
