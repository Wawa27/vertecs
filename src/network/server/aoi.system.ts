import { Entity, System } from "../../core";
import { Transform } from "../../math";
import type AoiClientHandler from "./AoiClientHandler";
import type AoiServerNetworkSystem from "./AoiServerNetworkSystem";

type VisibilityWindow = {
    observer: Entity;
    x: number;
    y: number;
    z: number;
    lastX: number;
    lastY: number;
    lastZ: number;
    boundary: Set<Entity>;
};

type Target = {
    components: Entity["components"];
    anchor?: Entity;
    transform?: Transform;
    rule?: (client: AoiClientHandler) => boolean;
    x?: number;
    y?: number;
    z?: number;
};

function sameComponents(
    previous: Entity["components"],
    current: Entity["components"]
): boolean {
    if (previous.length !== current.length) return false;
    for (let i = 0; i < previous.length; i++) {
        if (previous[i] !== current[i]) return false;
    }
    return true;
}

/** Optional spatial filtering for one replication system. */
export default class AoiSystem extends System<[]> {
    #windows = new WeakMap<AoiClientHandler, VisibilityWindow>();

    #targets = new WeakMap<Entity, Target>();

    readonly #margin: number;

    constructor(
        private readonly network: AoiServerNetworkSystem,
        public readonly viewRadius: number
    ) {
        super([], network.tps);
        this.#margin = Math.min(32, viewRadius);
        if (!Number.isFinite(viewRadius) || viewRadius < 0)
            throw new RangeError("Invalid AOI radius");
    }

    public override async onStart(): Promise<void> {
        this.network.attachAoi(this);
    }

    public override async onStop(): Promise<void> {
        this.#windows = new WeakMap();
        this.#targets = new WeakMap();
        this.network.detachAoi(this);
    }

    public forget(entity: Entity, clients: AoiClientHandler[]): void {
        this.#targets.delete(entity);
        clients.forEach((client) =>
            this.#windows.get(client)?.boundary.delete(entity)
        );
    }

    public update(clients: AoiClientHandler[], entities: Entity[]) {
        const entered = new Map<AoiClientHandler, string[]>();
        if (!clients.length) return entered;
        const changed = this.#changedTargets(entities);
        clients.forEach((client) => {
            const observer = client.observerEntity;
            const origin = observer.getComponent(Transform);
            if (!origin) {
                this.#windows.delete(client);
                client.updateRelevance([]);
                return;
            }
            const [x, y, z] = origin.position;
            const visible = (entity: Entity) => {
                if (entity.id === observer.id) return true;
                const target = this.#targets.get(entity);
                const position = target?.transform?.position;
                return (
                    !!position &&
                    position.squaredDistance(origin.position) <=
                        this.viewRadius ** 2 &&
                    (!target?.rule || target.rule(client))
                );
            };
            const previous = this.#windows.get(client);
            if (
                !previous ||
                previous.observer !== observer ||
                !(
                    (x - previous.x) ** 2 +
                        (y - previous.y) ** 2 +
                        (z - previous.z) ** 2 <=
                    this.#margin ** 2
                )
            ) {
                const window = {
                    observer,
                    x,
                    y,
                    z,
                    lastX: x,
                    lastY: y,
                    lastZ: z,
                    boundary: new Set<Entity>(),
                };
                this.#windows.set(client, window);
                const relevant = new Set([observer.id]);
                entities.forEach((entity) => {
                    this.#classify(window, entity);
                    if (visible(entity)) relevant.add(entity.id);
                });
                entered.set(client, client.updateRelevance(relevant));
                return;
            }

            const ids: string[] = [];

            const update = (entity: Entity) => {
                if (client.updateEntityRelevance(entity.id, visible(entity)))
                    ids.push(entity.id);
            };
            if (
                previous.lastX !== x ||
                previous.lastY !== y ||
                previous.lastZ !== z
            ) {
                previous.boundary.forEach((entity) => {
                    if (!changed.has(entity)) update(entity);
                });
                previous.lastX = x;
                previous.lastY = y;
                previous.lastZ = z;
            }
            changed.forEach((entity) => {
                this.#classify(previous, entity);
                update(entity);
            });
            if (ids.length) entered.set(client, ids);
        });
        return entered;
    }

    // Replication calls update after processing input, before sending snapshots.
    protected onLoop(): void {}

    // One shared pass catches in-place vector writes and component replacements.
    // Visibility rules can change without any movement.
    #changedTargets(entities: Entity[]): Set<Entity> {
        const changed = new Set<Entity>();
        entities.forEach((entity) => {
            const { components } = entity;
            let target = this.#targets.get(entity);
            if (!target || !sameComponents(target.components, components)) {
                const anchor = this.network.relevanceAnchor(entity);
                target = {
                    components: components.slice(),
                    anchor,
                    transform: anchor?.getComponent(Transform),
                    rule: this.network.visibilityRule(entity),
                };
                this.#targets.set(entity, target);
                changed.add(entity);
            }
            if (target.anchor !== entity) {
                target.anchor ??= this.network.relevanceAnchor(entity);
                target.transform = target.anchor?.getComponent(Transform);
            }
            const position = target.transform?.position;
            if (
                target.rule ||
                target.x !== position?.[0] ||
                target.y !== position?.[1] ||
                target.z !== position?.[2]
            ) {
                target.x = position?.[0];
                target.y = position?.[1];
                target.z = position?.[2];
                changed.add(entity);
            }
        });
        return changed;
    }

    // Only targets within one margin of the sphere can cross its boundary
    // while the observer remains within one margin of the anchor.
    #classify(window: VisibilityWindow, entity: Entity): void {
        const position = this.#targets.get(entity)?.transform?.position;
        if (position) {
            const d2 =
                (position[0] - window.x) ** 2 +
                (position[1] - window.y) ** 2 +
                (position[2] - window.z) ** 2;
            const radius = this.viewRadius;
            if (
                d2 >= (radius - this.#margin) ** 2 &&
                d2 <= (radius + this.#margin) ** 2
            ) {
                window.boundary.add(entity);
                return;
            }
        }
        window.boundary.delete(entity);
    }
}
