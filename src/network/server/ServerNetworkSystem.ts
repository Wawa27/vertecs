import { IncomingMessage } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { EcsManager, Entity } from "../../core";
import ClientHandler from "./ClientHandler";
import NetworkSnapshot from "../NetworkSnapshot";
import type { Component, ComponentClass } from "../../core";
import NetworkComponent, {
    SerializedNetworkComponent,
} from "../network.component";
import SerializedNetworkEntity from "../SerializedNetworkEntity";
import IsPrefab from "../../utils/prefabs/IsPrefab";
import type Command from "../commands/Command";
import type { SerializedCommand } from "../commands";
import CommandHandler, { CommandContext } from "../commands/CommandHandler";
import CommandRegistry from "../commands/CommandRegistry";
import SetupCommand from "../commands/SetupCommand";
import NetworkSystem, { type NetworkRow } from "../network.system";

const payloadSource = Symbol("server payload source");

type ServerPayload = SerializedNetworkComponent<any> & {
    [payloadSource]?: Readonly<{ component: NetworkComponent<any> }>;
};

type ComponentCapture = {
    entity: Entity;
    payload: ServerPayload;
    dataJson: string | undefined;
    audienceGroup: string | undefined;
    networkUpdateRevision: number;
    checkedRevision?: number;
};

function freezeData(data: unknown): unknown {
    if (data !== null && typeof data === "object") {
        Object.values(data).forEach(freezeData);
        Object.freeze(data);
    }
    return data;
}

type ClientHandlerConstructor = new (
    ecsManager: EcsManager,
    webSocket: WebSocket,
    serverNetworkSystem: ServerNetworkSystem
) => ClientHandler;

/**
 * This class is responsible for managing all the clients connected to the server.
 */
export default class ServerNetworkSystem extends NetworkSystem {
    #webSocketServer?: WebSocketServer;

    protected $clientHandlers: ClientHandler[];

    readonly #ClientHandlerConstructor: ClientHandlerConstructor;

    readonly #gameState: NetworkSnapshot;

    readonly #commandRegistry: CommandRegistry;

    readonly #captures = new WeakMap<NetworkComponent<any>, ComponentCapture>();

    readonly #published = new WeakMap<
        NetworkComponent<any>,
        ComponentCapture
    >();

    readonly #port: number;

    public constructor(
        allowedNetworkComponents: ComponentClass[],
        clientHandlerConstructor: ClientHandlerConstructor,
        commandRegistry?: CommandRegistry,
        tps?: number,
        port?: number
    ) {
        super(allowedNetworkComponents, tps);

        this.#ClientHandlerConstructor = clientHandlerConstructor;
        this.$clientHandlers = [];
        this.#gameState = new NetworkSnapshot();
        this.#commandRegistry = commandRegistry ?? new CommandRegistry();
        this.#port = port ?? 8080;
    }

    public async onStart(): Promise<void> {
        this.#webSocketServer = new WebSocketServer({
            port: this.#port,
            perMessageDeflate: {
                zlibDeflateOptions: {
                    chunkSize: 64 * 1024,
                    memLevel: 7,
                    level: 3,
                },
                zlibInflateOptions: {
                    chunkSize: 10 * 1024,
                },
                clientNoContextTakeover: true,
                serverNoContextTakeover: true,
                serverMaxWindowBits: 10,
                concurrencyLimit: 10,
                threshold: 1024,
            },
        });

        console.log("Listening for connections... ");
        this.#webSocketServer.on(
            "connection",
            (webSocket, request: IncomingMessage) => {
                console.log(`New connection : ${request.socket.remoteAddress}`);
                webSocket.on("error", () => webSocket.terminate());
                this.admitConnection(webSocket, () => {
                    if (webSocket.readyState !== WebSocket.OPEN) return;
                    const clientHandler = new this.#ClientHandlerConstructor(
                        this.ecsManager!,
                        webSocket,
                        this
                    );
                    this.$clientHandlers.push(clientHandler);
                    clientHandler.onConnect();
                    clientHandler.sendCommand(
                        new SetupCommand(clientHandler.clientEntity.id)
                    );

                    webSocket.on("close", () => {
                        console.log(
                            `Connection closed : ${request.socket.remoteAddress}`
                        );
                        const clientHandler = this.$clientHandlers.find(
                            (clientHandler) =>
                                clientHandler.webSocket === webSocket
                        );
                        if (clientHandler) {
                            clientHandler.onDisconnect();
                            this.$clientHandlers.splice(
                                this.$clientHandlers.indexOf(clientHandler),
                                1
                            );
                        }
                    });
                });
            }
        );
    }

    public async onStop(): Promise<void> {
        this.#webSocketServer?.close();
    }

    public onEntityEligible(entity: Entity, components: NetworkRow) {}

    public onEntityNoLongerEligible(entity: Entity, components: NetworkRow) {
        const networkEntity = this.#gameState.entities.get(entity.id);

        if (networkEntity) {
            networkEntity.isDestroyed = true;
            this.$clientHandlers.forEach((clientHandler) =>
                clientHandler.sendEntity(networkEntity)
            );
        }
    }

    /** Build a complete private snapshot without advancing the shared delta cache. */
    public serializeFullEntity(
        entity: Entity,
        components: readonly (Component | undefined)[]
    ): SerializedNetworkEntity | undefined {
        return this.#serializeEntity(entity, true, components);
    }

    public processClientSnapshots(): void {
        this.$clientHandlers.forEach((clientHandler) => {
            clientHandler.processClientSnapshot();
        });
    }

    /**
     * Dispatches a received command to its registered handler.
     * @param serializedCommand
     * @param clientHandler The client that sent the command.
     */
    public onCommand(
        serializedCommand: SerializedCommand,
        clientHandler: ClientHandler
    ): void {
        const handler = this.#commandRegistry.get(serializedCommand.type);
        if (!handler) {
            console.warn(`Received unknown command ${serializedCommand.type}`);
            return;
        }

        const { commandClass: CommandClass } = handler;
        const command = new CommandClass();
        command.deserialize(serializedCommand);

        const context: CommandContext = {
            ecsManager: this.ecsManager!,
            senderId: clientHandler.clientEntity.id,
        };

        if (handler.accept(command, context)) {
            handler.execute(command, context);
        } else {
            console.warn(`Command ${command.type} was rejected`);
        }
    }

    /**
     * Registers a command handler used to dispatch client commands.
     * @param handler
     */
    public registerCommandHandler(handler: CommandHandler<any>): void {
        this.#commandRegistry.register(handler);
    }

    /**
     * Broadcasts a command to all clients.
     * @param command
     */
    public broadcastCommand(command: Command) {
        this.$clientHandlers.forEach((clientHandler) => {
            clientHandler.sendCommand(command);
        });
    }

    public sendCommandToClient(clientId: string, command: Command) {
        const clientHandler = this.$clientHandlers.find(
            (clientHandler) => clientHandler.clientEntity.id === clientId
        );
        if (clientHandler) {
            clientHandler.sendCommand(command);
        } else {
            console.warn(`Client ${clientId} not found. Cannot send command.`);
        }
    }

    public getSendableComponent(
        entityId: string,
        componentName: string,
        payload: SerializedNetworkComponent<any>,
        groups: ReadonlySet<string>
    ): SerializedNetworkComponent<any> | undefined {
        const source = (payload as ServerPayload)[payloadSource];
        const capture = source && this.#captures.get(source.component);
        if (
            !source ||
            !capture ||
            source !== capture.payload[payloadSource] ||
            !Object.is(capture.payload.data, payload.data) ||
            componentName !== payload.className
        )
            return undefined;

        const { entity } = capture;
        const { component } = source;
        const { audience } = component;
        const group = audience === "public" ? undefined : audience.group;
        if (
            entity.id !== entityId ||
            component.entity !== entity ||
            capture.payload.className !== componentName ||
            entity.getComponent(component.constructor as ComponentClass) !==
                component ||
            (capture.audienceGroup !== undefined &&
                !groups.has(capture.audienceGroup)) ||
            capture.payload.ownerId !== component.ownerId ||
            capture.payload.scope !== component.scope ||
            (group !== undefined && !groups.has(group))
        )
            return undefined;

        return capture.payload;
    }

    /** Delay handler creation until an application handshake succeeds. */
    protected admitConnection(_socket: WebSocket, accept: () => void): void {
        accept();
    }

    protected serializeEntity(
        entity: Entity,
        components: readonly (Component | undefined)[]
    ): SerializedNetworkEntity | undefined {
        return this.#serializeEntity(entity, false, components);
    }

    protected serializeComponent(
        component: NetworkComponent<any>
    ): SerializedNetworkComponent<any> | undefined {
        const published = this.#published.get(component);
        const { revision } = component;
        const { audience } = component;
        const audienceGroup =
            audience === "public" ? undefined : audience.group;
        const isDirty =
            !published ||
            published.networkUpdateRevision !==
                component.networkUpdateRevision ||
            ((revision === undefined ||
                revision !== published.checkedRevision) &&
                component.isDirty(published.payload.data));
        if (
            published &&
            published === this.#captures.get(component) &&
            published.audienceGroup === audienceGroup &&
            published.payload.ownerId === component.ownerId &&
            published.payload.scope === component.scope &&
            !isDirty
        ) {
            // A sub-threshold change advances the check, not the published baseline.
            if (published.checkedRevision !== revision)
                published.checkedRevision = revision;
            return undefined;
        }

        if (published && isDirty) {
            component.updateTimestamp = Math.max(
                Date.now(),
                (component.updateTimestamp ?? -1) + 1
            );
        }

        const capture = this.#captureComponent(component, false);
        capture.checkedRevision = revision;
        this.#published.set(component, capture);
        return capture.payload;
    }

    protected onLoop(
        components: NetworkRow[],
        entities: Entity[],
        deltaTime: number
    ): void {
        this.processClientSnapshots();

        // Add latest destroyed entities to the delta game state
        this.#gameState.entities.forEach((networkEntity) => {
            if (networkEntity.isDestroyed) {
                this.$clientHandlers.forEach((clientHandler) => {
                    clientHandler.sendEntity(networkEntity);
                });
                this.#gameState.entities.delete(networkEntity.id);
            }
        });

        entities.forEach((entity, index) => {
            const serializedEntity = this.serializeEntity(
                entity,
                components[index]
            );

            if (serializedEntity) {
                this.$clientHandlers.forEach((clientHandler) => {
                    clientHandler.sendEntity(serializedEntity);
                });

                // Update game state
                const currentSnapshotEntity = this.#gameState.entities.get(
                    serializedEntity.id
                );
                if (!currentSnapshotEntity) {
                    this.#gameState.entities.set(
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

        this.$clientHandlers.forEach((clientHandler) => {
            clientHandler.updateClient();
        });
    }

    #serializeEntity(
        entity: Entity,
        full: boolean,
        components: readonly (Component | undefined)[]
    ): SerializedNetworkEntity | undefined {
        const serializedEntity = new SerializedNetworkEntity(
            entity.id,
            new Map(),
            false,
            entity.tags,
            entity.getComponent(IsPrefab)?.prefabName,
            entity.name,
            entity.parent?.id
        );

        components.forEach((serializableComponent) => {
            if (!(serializableComponent instanceof NetworkComponent)) return;
            const payload = full
                ? this.#captureComponent(serializableComponent, true).payload
                : this.serializeComponent(serializableComponent);
            if (payload)
                serializedEntity.components.set(payload.className, payload);
        });

        if (serializedEntity.components.size > 0) {
            return serializedEntity;
        }

        return undefined;
    }

    #captureComponent(
        component: NetworkComponent<any>,
        full: boolean
    ): ComponentCapture {
        const entity = component.entity!;
        const { audience, networkUpdateRevision } = component;
        const audienceGroup =
            audience === "public" ? undefined : audience.group;
        const snapshot = component.serialize(true);
        const dataJson = JSON.stringify(snapshot.data);
        const previous = this.#captures.get(component);
        if (
            previous?.entity === entity &&
            previous.dataJson === dataJson &&
            previous.audienceGroup === audienceGroup &&
            previous.networkUpdateRevision === networkUpdateRevision &&
            previous.payload.ownerId === snapshot.ownerId &&
            previous.payload.scope === snapshot.scope &&
            (full ||
                previous.payload.updateTimestamp === snapshot.updateTimestamp)
        )
            return previous;

        const payload: ServerPayload = Object.freeze({
            ...snapshot,
            data:
                dataJson === undefined
                    ? undefined
                    : freezeData(JSON.parse(dataJson)),
            // A capture has a unique token. Spreads retain it and JSON omits it.
            [payloadSource]: Object.freeze({ component }),
        });
        const capture = {
            entity,
            payload,
            dataJson,
            audienceGroup,
            networkUpdateRevision,
        };
        this.#captures.set(component, capture);

        // A private full read updates an existing cache entry without marking the
        // new capture published. Existing observers still get the next delta.
        const cached = full && this.#gameState.entities.get(entity.id);
        if (cached && !cached.isDestroyed) {
            const cachedPayload = cached.components.get(payload.className) as
                | ServerPayload
                | undefined;
            if (cachedPayload?.[payloadSource]?.component === component)
                cached.components.set(payload.className, payload);
        }

        return capture;
    }

    public get gameState(): NetworkSnapshot {
        return this.#gameState;
    }

    public get commandRegistry(): CommandRegistry {
        return this.#commandRegistry;
    }
}
