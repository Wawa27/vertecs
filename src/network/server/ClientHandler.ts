import { WebSocket } from "ws";
import { EcsManager, Entity } from "../../core";
import NetworkSnapshot, { CLIENT_READY } from "../NetworkSnapshot";
import SerializedNetworkEntity from "../SerializedNetworkEntity";
import NetworkComponent, {
    SerializedNetworkComponent,
} from "../network.component";
import { ComponentClassConstructor } from "../../core/Component";
import ServerNetworkSystem from "./ServerNetworkSystem";
import IsPlayer from "../IsPlayer";
import IsNetworked from "../is-networked.component";
import type Command from "../commands/Command";

export default class ClientHandler {
    #serverNetworkSystem: ServerNetworkSystem;

    protected ecsManager: EcsManager;

    protected $webSocket: WebSocket;

    readonly $clientEntity: Entity;

    #clientSnapshots: NetworkSnapshot[];

    #stagingSnapshot: NetworkSnapshot;

    #networkGroups?: ReadonlySet<string>;

    #nextServerRevision: number;

    #clientReady = false;

    #lastProcessedClientRevision: number;

    #clientAcknowledgementPending: boolean;

    #forceUpdate: boolean;

    public constructor(
        ecsManager: EcsManager,
        webSocket: WebSocket,
        serverNetworkSystem: ServerNetworkSystem
    ) {
        this.ecsManager = ecsManager;
        this.$webSocket = webSocket;
        this.#clientSnapshots = [];
        this.$webSocket.on("message", (data: any) => {
            const raw = data.toString();
            if (raw === CLIENT_READY) {
                if (!this.#clientReady && this.#nextServerRevision > 1) {
                    this.#clientReady = true;
                    this.onClientReady();
                }
                return;
            }
            if (!this.canReceiveSnapshot()) return;
            this.#clientSnapshots.push(
                JSON.parse(raw, NetworkSnapshot.reviver)
            );
        });
        this.#forceUpdate = true;
        this.#stagingSnapshot = new NetworkSnapshot();
        this.#nextServerRevision = 1;
        this.#lastProcessedClientRevision = 0;
        this.#clientAcknowledgementPending = false;
        this.#serverNetworkSystem = serverNetworkSystem;

        this.$clientEntity = this.ecsManager!.createEntity();
        this.$clientEntity.name = `client-entity-${this.$clientEntity.id}`;
        this.$clientEntity.addComponent(new IsPlayer());
        this.$clientEntity.addComponent(new IsNetworked(this.$clientEntity.id));
    }

    public onConnect(): void {
        this.#serverNetworkSystem.gameState.entities.forEach((entity) => {
            this.sendEntity(entity);
        });
    }

    public onDisconnect(): void {
        this.$clientEntity.destroy();
    }

    public sendEntity(snapshot: SerializedNetworkEntity): void {
        this.#networkGroups ??= new Set();
        const groups = this.#networkGroups;
        const pending = this.#stagingSnapshot.entities.get(snapshot.id);
        const merge = pending && !pending.isDestroyed && !snapshot.isDestroyed;
        const components = merge ? pending.components : new Map();

        if (!snapshot.isDestroyed) {
            snapshot.components.forEach((payload, name) => {
                const current = this.#serverNetworkSystem.getSendableComponent(
                    snapshot.id,
                    name,
                    payload,
                    groups
                );
                if (current) components.set(name, current);
            });
            if (merge || !components.size) return;
        }

        // Each connection owns its staging map. Tombstones carry no payload.
        this.#stagingSnapshot.entities.set(
            snapshot.id,
            new SerializedNetworkEntity(
                snapshot.id,
                components,
                snapshot.isDestroyed,
                snapshot.tags,
                snapshot.prefabName,
                snapshot.name,
                snapshot.parentId
            )
        );
    }

    public updateClient(): void {
        this.#networkGroups ??= new Set();
        const groups = this.#networkGroups;
        // Audience changes after staging also apply to this frame.
        this.#stagingSnapshot.entities.forEach((entity, id) => {
            if (entity.isDestroyed) return;
            entity.components.forEach((payload, name) => {
                if (
                    !this.#serverNetworkSystem.getSendableComponent(
                        id,
                        name,
                        payload,
                        groups
                    )
                )
                    entity.components.delete(name);
            });
            if (!entity.components.size)
                this.#stagingSnapshot.entities.delete(id);
        });
        if (
            this.#forceUpdate ||
            this.#stagingSnapshot.commands.length > 0 ||
            this.#stagingSnapshot.entities.size > 0 ||
            this.#clientAcknowledgementPending
        ) {
            this.#stagingSnapshot.revision = this.#nextServerRevision;
            this.#stagingSnapshot.ackRevision =
                this.#lastProcessedClientRevision;
            this.#stagingSnapshot.timestamp = Date.now();
            this.webSocket.send(JSON.stringify(this.#stagingSnapshot));
            this.#nextServerRevision += 1;
            this.#stagingSnapshot = new NetworkSnapshot();
            this.#clientAcknowledgementPending = false;
        }

        this.#forceUpdate = false;
    }

    public processClientSnapshot(): void {
        const snapshots = this.#clientSnapshots;
        this.#clientSnapshots = [];

        snapshots.forEach((snapshot) => {
            const hasClientPayload =
                snapshot.entities.size > 0 || snapshot.commands.length > 0;
            if (!hasClientPayload) {
                return;
            }

            if (
                !Number.isSafeInteger(snapshot.revision) ||
                snapshot.revision !== this.#lastProcessedClientRevision + 1
            ) {
                return;
            }

            snapshot.entities.forEach((serializedEntity) => {
                this.deserializeEntity(serializedEntity);
            });
            snapshot.commands.forEach((serializedCommand) => {
                this.#serverNetworkSystem.onCommand(serializedCommand, this);
            });
            this.#lastProcessedClientRevision = snapshot.revision;
            this.#clientAcknowledgementPending = true;
        });
    }

    public sendCommand(command: Command): void {
        this.#stagingSnapshot.commands.push(command.serialize());
    }

    /** Set the connection's trusted membership once, before staging snapshots. */
    protected setNetworkGroups(groups: Iterable<string>): void {
        if (
            this.#networkGroups ||
            this.#stagingSnapshot.entities.size ||
            this.#nextServerRevision !== 1
        )
            throw new Error("Network groups must be set before replication");
        this.#networkGroups = new Set(groups);
    }

    /** Called once when the client reports applying the initial snapshot. */
    protected onClientReady(): void {}

    /** Check eligibility at receipt, before a later ready frame can change it. */
    protected canReceiveSnapshot(): boolean {
        return true;
    }

    protected canUpdateComponent(_entity: Entity, _className: string): boolean {
        return true;
    }

    private deserializeEntity(serializedEntity: SerializedNetworkEntity) {
        const targetEntity = this.ecsManager?.entities.find(
            (entity) => entity.id === serializedEntity.id
        );

        if (!targetEntity) {
            console.warn(
                `Received entity with id ${serializedEntity.id} but it doesn't exist`
            );
            return;
        }

        serializedEntity.components.forEach((networkComponent) => {
            if (
                this.canUpdateComponent(
                    targetEntity,
                    networkComponent.className
                )
            )
                this.deserializeComponent(networkComponent, targetEntity);
        });
    }

    private deserializeComponent(
        serializedNetworkComponent: SerializedNetworkComponent<any>,
        targetEntity: Entity
    ) {
        const ComponentConstructor =
            this.#serverNetworkSystem.$allowedNetworkComponents.find(
                (ComponentClass) =>
                    ComponentClass.name === serializedNetworkComponent.className
            ) as ComponentClassConstructor;

        if (!ComponentConstructor) {
            console.warn(
                `Received unknown component from server ${JSON.stringify(
                    serializedNetworkComponent
                )}`
            );
            return;
        }

        let component = targetEntity.getComponent(
            ComponentConstructor
        ) as NetworkComponent<any>;

        if (!component) {
            component = new ComponentConstructor();
            targetEntity.addComponent(component);
        }

        // Server-side authority: reject client updates the component does not
        // accept before applying the revisioned client state.
        const { data } = serializedNetworkComponent;
        if (!component.accept(data)) {
            component.requestNetworkUpdate();
            return;
        }

        component.updateTimestamp = serializedNetworkComponent.updateTimestamp;
        // Ownership and visibility are always assigned by the server.
        component.deserialize({
            ...serializedNetworkComponent,
            ownerId: component.ownerId,
            scope: component.scope,
        });
    }

    public get webSocket(): WebSocket {
        return this.$webSocket;
    }

    public get forceUpdate(): boolean {
        return this.#forceUpdate;
    }

    public set forceUpdate(forceUpdate: boolean) {
        this.#forceUpdate = forceUpdate;
    }

    public get clientEntity(): Entity {
        return this.$clientEntity;
    }

    public get lastProcessedClientRevision(): number {
        return this.#lastProcessedClientRevision;
    }
}
