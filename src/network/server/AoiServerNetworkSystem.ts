import { WebSocket } from "ws";
import type { NetworkRow } from "../network.system";
import type AoiSystem from "./aoi.system";
import { EcsManager, Entity } from "../../core";
import type { ComponentClass } from "../../core/Component";
import { Transform } from "../../math";
import type Command from "../commands/Command";
import CommandRegistry from "../commands/CommandRegistry";
import ServerNetworkSystem from "./ServerNetworkSystem";
import AoiClientHandler from "./AoiClientHandler";

type AoiClientHandlerConstructor = new (
    ecsManager: EcsManager,
    webSocket: WebSocket,
    serverNetworkSystem: ServerNetworkSystem
) => AoiClientHandler;

/**
 * A {@link ServerNetworkSystem} variant that only sends each client the
 * entities within its area of interest instead of the whole world.
 *
 * Register AoiSystem for spatial filtering. Visibility rules also apply
 * without a radius, for example to protect private entities.
 */
export default class AoiServerNetworkSystem extends ServerNetworkSystem {
    readonly #networkedEntities = new Map<string, Entity>();

    #aoi?: AoiSystem;

    public constructor(
        allowedNetworkComponents: ComponentClass[],
        clientHandlerConstructor: AoiClientHandlerConstructor,
        commandRegistry?: CommandRegistry,
        tps?: number,
        port?: number
    ) {
        super(
            allowedNetworkComponents,
            clientHandlerConstructor,
            commandRegistry,
            tps,
            port
        );
    }

    public attachAoi(system: AoiSystem): void {
        if (this.#aoi && this.#aoi !== system)
            throw new Error("AOI already registered");
        this.#aoi = system;
    }

    public detachAoi(system: AoiSystem): void {
        if (this.#aoi === system) this.#aoi = undefined;
    }

    /** Select a shared spatial anchor for replicas that must enter and leave together. */
    public relevanceAnchor(entity: Entity): Entity | undefined {
        return entity;
    }

    /** Rules are cached until components change and evaluated every tick. */
    public visibilityRule(
        entity: Entity
    ): ((client: AoiClientHandler) => boolean) | undefined {
        return undefined;
    }

    /**
     * Send to clients that already observe the entity. With a radius, both
     * endpoints need world positions and the boundary is inclusive.
     */
    public broadcastToObservers(
        entityId: string,
        command: Command,
        maxDistance?: number
    ): void {
        const target = this.#networkedEntities.get(entityId);
        if (!target) return;
        if (
            maxDistance !== undefined &&
            (!Number.isFinite(maxDistance) || maxDistance < 0)
        )
            return;
        const origin =
            maxDistance === undefined
                ? undefined
                : target.getComponent(Transform)?.getWorldPosition();
        if (maxDistance !== undefined && !origin) return;
        const radiusSquared =
            maxDistance === undefined ? Infinity : maxDistance ** 2;

        this.$clientHandlers.forEach((client) => {
            if (
                !(client instanceof AoiClientHandler) ||
                !client.isEntityRelevant(entityId)
            )
                return;
            if (origin) {
                const observer = client.observerEntity
                    .getComponent(Transform)
                    ?.getWorldPosition();
                if (!observer) return;
                const distanceSquared = origin.squaredDistance(observer);
                if (
                    !Number.isFinite(distanceSquared) ||
                    distanceSquared > radiusSquared
                )
                    return;
            }
            client.sendCommand(command);
        });
    }

    public override async onStop(): Promise<void> {
        this.#networkedEntities.clear();
        await super.onStop();
    }

    public override onEntityEligible(entity: Entity, components: NetworkRow) {
        this.#networkedEntities.set(entity.id, entity);
        // Store new networked entities immediately so their initial snapshot
        // is available to clients entering their AOI.
        if (!this.gameState.entities.has(entity.id)) {
            // A reattached entity may already have a delta cursor.
            const serializedEntity = this.serializeFullEntity(
                entity,
                components
            );
            if (serializedEntity) {
                this.gameState.entities.set(
                    serializedEntity.id,
                    serializedEntity
                );
            }
        }
    }

    public override onEntityNoLongerEligible(
        entity: Entity,
        components: NetworkRow
    ) {
        this.#networkedEntities.delete(entity.id);
        const clients = this.$clientHandlers as AoiClientHandler[];
        this.#aoi?.forget(entity, clients);
        clients.forEach((client) =>
            client.updateEntityRelevance(entity.id, false)
        );
        this.gameState.entities.delete(entity.id);
    }

    /**
     * Returns the entity ids a given client should currently receive.
     * Default: every networked entity (no AOI filtering). Override to cull.
     */
    protected getRelevantEntityIdsForClient(
        clientHandler: AoiClientHandler,
        entities: Entity[]
    ): Set<string> {
        const relevant = new Set<string>();
        const observer = clientHandler.observerEntity;
        if (entities.includes(observer)) relevant.add(observer.id);
        entities.forEach((entity) => {
            const rule = this.visibilityRule(entity);
            if (!rule || rule(clientHandler)) relevant.add(entity.id);
        });
        return relevant;
    }

    protected updateAreasOfInterest(
        entities: Entity[]
    ): Map<AoiClientHandler, string[]> {
        if (this.#aoi)
            return this.#aoi.update(
                this.$clientHandlers as AoiClientHandler[],
                entities
            );
        // Update each client's area of interest. Entities leaving the client's
        // relevance set are marked destroyed.
        const enteredByClient = new Map<AoiClientHandler, string[]>();
        this.$clientHandlers.forEach((clientHandler) => {
            const aoiClientHandler = clientHandler as AoiClientHandler;
            const relevantIds = this.getRelevantEntityIdsForClient(
                aoiClientHandler,
                entities
            );
            enteredByClient.set(
                aoiClientHandler,
                aoiClientHandler.updateRelevance(relevantIds)
            );
        });

        return enteredByClient;
    }

    protected override onLoop(
        components: NetworkRow[],
        entities: Entity[],
        deltaTime: number
    ): void {
        this.processClientSnapshots();

        const enteredByClient = this.updateAreasOfInterest(entities);

        entities.forEach((entity, index) => {
            const serializedEntity = this.serializeEntity(
                entity,
                components[index]
            );

            if (serializedEntity) {
                this.$clientHandlers.forEach((clientHandler) => {
                    const aoiClientHandler = clientHandler as AoiClientHandler;
                    if (aoiClientHandler.isEntityRelevant(entity.id)) {
                        aoiClientHandler.sendEntity(serializedEntity);
                    }
                });

                // Update game state
                const currentSnapshotEntity = this.gameState.entities.get(
                    serializedEntity.id
                );
                if (!currentSnapshotEntity) {
                    this.gameState.entities.set(
                        serializedEntity.id,
                        serializedEntity
                    );
                } else {
                    serializedEntity.components.forEach((networkComponent) => {
                        currentSnapshotEntity.components.set(
                            networkComponent.className,
                            networkComponent
                        );
                    });
                }
            }
        });

        // Send full state for entities that just entered a client's AOI, so
        // the client can spawn them.
        enteredByClient.forEach((enteredIds, aoiClientHandler) => {
            enteredIds.forEach((entityId) => {
                const fullEntity = this.gameState.entities.get(entityId);
                if (fullEntity) {
                    aoiClientHandler.sendEntity(fullEntity);
                }
            });
        });

        this.$clientHandlers.forEach((clientHandler) => {
            clientHandler.updateClient();
        });
    }
}
