import System, { DEFAULT_SERVER_TPS, tickAnchor } from "./System";
import type { EntityOptions } from "./Entity";
import Entity from "./Entity";
import type { ComponentClass } from "./Component";
import Component from "./Component";
import DependencyGraph from "./DependencyGraph";

type EcsGroup = {
    entities: Entity[];
    components: (Component | undefined)[][];
    /** Required slots followed by optional slots, in onLoop order. */
    filter: ComponentClass[];
    systems: System<any>[];
};

export type SystemConstructor<T extends System> = new (...args: any[]) => T;

/**
 * The system manager is responsible for managing all the systems
 */
export default class EcsManager {
    #entities: Entity[] = [];

    readonly ecsGroups: Map<ComponentClass[], EcsGroup>;

    isStarted: boolean;

    #loopTime: number;

    #exclusive?: System<any>;

    readonly #maxTps: number;

    #period = 0;

    #tickTime?: number;

    // Only animation frames use bare numbers, even when timers return numeric IDs.
    #loopHandle?: number | { timer: ReturnType<typeof setTimeout> };

    /** Node schedules at the highest system rate, optionally capped by maxTps. */
    public constructor({ maxTps }: { maxTps?: number } = {}) {
        if (maxTps !== undefined && (!Number.isFinite(maxTps) || maxTps <= 0)) {
            throw new RangeError("maxTps must be finite and positive");
        }
        this.#maxTps = maxTps ?? Infinity;
        this.ecsGroups = new Map();
        this.isStarted = false;
        this.#loopTime = 0;
    }

    /** Keep one system ticking while the rest of the world is suspended. */
    public suspendExcept(system: System<any>): void {
        this.#exclusive = system;
    }

    public resume(): void {
        if (!this.#exclusive) return;
        this.#exclusive = undefined;
        const now = performance.now();
        this.ecsGroups.forEach((group) =>
            group.systems.forEach((system) => {
                system.lastUpdateTime = now;
            })
        );
    }

    /**
     * Create a new entity and add it to this ecs manager
     * @param options
     */
    public createEntity(options?: EntityOptions): Entity {
        return new Entity({ ...options, ecsManager: this });
    }

    /**
     * Add a system to the system manager
     */
    public async addSystem(system: System<any>): Promise<void> {
        system.onAddedToEcsManager(this);

        let ecsGroup = this.ecsGroups.get(system.filter);

        if (!system.hasStarted) {
            await system.start(this);
        }

        if (!ecsGroup) {
            ecsGroup = {
                entities: [],
                components: [],
                filter: [...system.filter, ...system.optionalFilter],
                systems: [system],
            };
            this.ecsGroups.set(system.filter, ecsGroup);
        }

        this.#entities?.forEach((entity) => {
            if (
                ecsGroup &&
                this.isEntityEligibleToGroup(system.filter, entity)
            ) {
                const components = entity.getComponents(ecsGroup.filter);
                ecsGroup.entities.push(entity);
                ecsGroup.components.push(components);
                system.onEntityEligible(entity, components);
            }
        });

        await system.initialize();
        this.refreshTickRate();
    }

    public removeSystem(SystemConstructor: SystemConstructor<any>): void {
        const system = this.findSystem(SystemConstructor);

        if (!system) {
            return;
        }

        const ecsGroup = this.ecsGroups.get(system.filter);
        if (!ecsGroup) {
            return;
        }
        const systemIndex = ecsGroup.systems.indexOf(system);
        if (systemIndex === -1) {
            return;
        }

        ecsGroup.systems.splice(systemIndex, 1);
        if (ecsGroup.systems.length === 0) {
            this.ecsGroups.delete(system.filter);
        }

        ecsGroup.entities.forEach((entity, i) => {
            const components = ecsGroup.components[i];
            system.onEntityNoLongerEligible(entity, components);
        });

        system.stop();
        this.refreshTickRate();
    }

    /**
     * The entry point of the ECS engine
     */
    public async start(): Promise<void> {
        if (this.isStarted) return;
        this.isStarted = true;

        Array.from(this.ecsGroups.values()).forEach((ecsGroup) => {
            ecsGroup.systems.forEach(async (system) => {
                if (!system.hasStarted) {
                    await system.start(this);
                }
            });
        });
        if (typeof requestAnimationFrame === "undefined") {
            this.refreshTickRate();
        } else {
            this.#loopHandle = { timer: setTimeout(this.loop) };
        }
    }

    /** Called only when the set of requested rates changes. */
    public refreshTickRate(): void {
        if (!this.isStarted || typeof requestAnimationFrame !== "undefined")
            return;
        let fastest = 0;
        this.ecsGroups.forEach(({ systems }) =>
            systems.forEach(({ tps }) => {
                if (Number.isFinite(tps)) fastest = Math.max(fastest, tps);
            })
        );
        const period =
            1000 / Math.min(fastest || DEFAULT_SERVER_TPS, this.#maxTps);
        if (this.ecsGroups.size && this.#period === period) return;
        this.#period = period;
        this.#updateTimer();
    }

    public async stop(): Promise<void> {
        this.isStarted = false;
        this.#updateTimer();
        const stopping: Promise<void>[] = [];
        this.ecsGroups.forEach((group) => {
            group.systems.forEach((system) => {
                if (system.hasStarted) stopping.push(system.stop());
            });
        });
        await Promise.all(stopping);
    }

    /**
     * Add multiple entities to the system manager
     */
    public addEntities(entities: Entity[]) {
        entities.forEach((entity) => {
            if (entity.ecsManager !== this) {
                this.addEntity(entity);
            }
        });
    }

    /**
     * Add an entity to the system manager
     */
    public addEntity(newEntity: Entity) {
        if (this.#entities.find((entity) => entity.id === newEntity.id)) {
            throw new Error(`Entity found with same ID: ${newEntity.id}`);
        }

        newEntity.ecsManager = this;

        Array.from(this.ecsGroups.entries()).forEach(([filter, ecsGroup]) => {
            if (
                this.isEntityEligibleToGroup(filter, newEntity) &&
                !ecsGroup.entities.includes(newEntity)
            ) {
                ecsGroup.entities.push(newEntity);
                const components = newEntity.getComponents(ecsGroup.filter);
                ecsGroup.components.push(components);
                ecsGroup.systems.forEach((system) =>
                    system.onEntityEligible(newEntity, components)
                );
            }
        });

        if (newEntity.children.length > 0) {
            this.addEntities(newEntity.children);
        }

        this.#entities.push(newEntity);
    }

    public removeEntity(entity: Entity) {
        const entityIndex = this.#entities.indexOf(entity);
        if (entityIndex === -1) {
            return;
        }
        this.#entities.splice(entityIndex, 1);
        Array.from(this.ecsGroups.entries()).forEach(([filter, ecsGroup]) => {
            const entityIndex = ecsGroup.entities.indexOf(entity);
            if (entityIndex !== -1) {
                const components = ecsGroup.components[entityIndex];
                ecsGroup.systems.forEach((system) =>
                    system.onEntityNoLongerEligible(entity, components)
                );
                ecsGroup.entities.splice(entityIndex, 1);
                ecsGroup.components.splice(entityIndex, 1);
            }
        });
    }

    public destroyEntity(entityId: string): void {
        const entityToDestroy = this.#entities.find(
            (entity) => entity.id === entityId
        );
        entityToDestroy?.destroy();
    }

    /**
     * Loop through all the systems and call their loop method, this method should not be called manually,
     * see {@link start}
     */
    public readonly loop = () => {
        const start = performance.now();
        if (!this.isStarted) return;
        if (this.#period) {
            this.#tickTime = tickAnchor(this.#tickTime, this.#period, start);
        }

        const systems: System<any>[] = [];
        this.ecsGroups.forEach((ecsGroup) => {
            ecsGroup.systems.forEach((system) => systems.push(system));
        });

        DependencyGraph.getOrderedSystems(systems).forEach((system) => {
            if (this.#exclusive && this.#exclusive !== system) return;
            const ecsGroup = this.ecsGroups.get(system.filter);

            if (!ecsGroup) {
                return;
            }

            system.loop(ecsGroup.components as [][], ecsGroup.entities);
        });

        this.#loopTime = performance.now() - start;

        this.#updateTimer();
    };

    /**
     * Check if an entity components is eligible to a group filter
     */
    public isEntityEligibleToGroup(
        group: ComponentClass[],
        entity: Entity
    ): boolean {
        return group.every((systemComponentClass) =>
            entity.getComponent(systemComponentClass)
        );
    }

    /**
     * Called after a component is added to an entity
     * @param entity
     * @param component
     */
    public onComponentAddedToEntity(
        entity: Entity,
        component: Component
    ): void {
        this.ecsGroups.forEach((group, required) => {
            if (!group.filter.some((type) => component instanceof type)) return;
            if (!this.isEntityEligibleToGroup(required, entity)) return;
            const index = group.entities.indexOf(entity);
            const row = entity.getComponents(group.filter);
            if (index >= 0) {
                group.components[index] = row;
                return;
            }
            group.entities.push(entity);
            group.components.push(row);
            group.systems.forEach((system) =>
                system.onEntityEligible(entity, row)
            );
        });
    }

    public findSystem<T extends System<any>>(
        SystemConstructor: SystemConstructor<T>
    ): T | undefined {
        return Array.from(this.ecsGroups.values())
            .flatMap((ecsGroup) => ecsGroup.systems)
            .find((system) => system instanceof SystemConstructor) as
            | T
            | undefined;
    }

    /**
     * Called after a component is removed from an entity
     * This method will check if the entity is still eligible to the groups and flag it for deletion if not
     * @param entity
     * @param component
     */
    public onComponentRemovedFromEntity(
        entity: Entity,
        component: Component
    ): void {
        this.ecsGroups.forEach((group, required) => {
            if (!group.filter.some((type) => component instanceof type)) return;
            const index = group.entities.indexOf(entity);
            if (index < 0) return;
            if (this.isEntityEligibleToGroup(required, entity)) {
                group.components[index] = entity.getComponents(group.filter);
                return;
            }
            const row = group.components[index];
            group.systems.forEach((system) =>
                system.onEntityNoLongerEligible(entity, row)
            );
            group.entities.splice(index, 1);
            group.components.splice(index, 1);
        });
    }

    #updateTimer(): void {
        if (this.isStarted && typeof requestAnimationFrame !== "undefined") {
            this.#loopHandle = requestAnimationFrame(this.loop);
            return;
        }
        const handle = this.#loopHandle;
        if (typeof handle === "number") cancelAnimationFrame(handle);
        else if (handle) clearTimeout(handle.timer);

        if (!this.isStarted || !this.ecsGroups.size) {
            this.#loopHandle = undefined;
            this.#period = 0;
            this.#tickTime = undefined;
            return;
        }
        const now = performance.now();
        const deadline =
            this.#tickTime === undefined ? now : this.#tickTime + this.#period;
        const timer = setTimeout(
            this.loop,
            Math.max(0, Math.ceil(deadline - now))
        );
        if (typeof handle === "object") handle.timer = timer;
        else this.#loopHandle = { timer };
    }

    /** Shared scheduled time for server systems. Browsers use wall time. */
    public get tickTime(): number | undefined {
        return this.#tickTime;
    }

    public get entities(): Entity[] {
        return this.#entities;
    }

    public get loopTime(): number {
        return this.#loopTime;
    }
}
