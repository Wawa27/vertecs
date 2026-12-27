import { expect } from "chai";
import {
    ClientNetworkReceiveSystem,
    ClientNetworkSystem,
    EcsManager,
    Entity,
    IsNetworked,
    NetworkTransform,
    PrefabManager,
    SetupCommand,
    Transform,
} from "../../src";
import NetworkSnapshot, {
    CLIENT_READY,
} from "../../src/network/NetworkSnapshot";
import SerializedNetworkEntity from "../../src/network/SerializedNetworkEntity";

class FakeBrowserWebSocket {
    public static instance?: FakeBrowserWebSocket;

    readonly sent: string[] = [];

    readonly #listeners = new Map<string, ((event?: any) => void)[]>();

    public constructor(_address: string) {
        FakeBrowserWebSocket.instance = this;
    }

    public addEventListener(
        event: string,
        listener: (event?: any) => void
    ): void {
        const listeners = this.#listeners.get(event) ?? [];
        listeners.push(listener);
        this.#listeners.set(event, listeners);
    }

    public send(data: string): void {
        this.sent.push(data);
    }

    public open(): void {
        this.#emit("open");
    }

    public receive(snapshot: NetworkSnapshot): void {
        this.#emit("message", { data: JSON.stringify(snapshot) });
    }

    public close(code = 1000): void {
        this.#emit("close", { code });
    }

    #emit(event: string, data?: any): void {
        this.#listeners.get(event)?.forEach((listener) => listener(data));
    }
}

class RevisionClientNetworkSystem extends ClientNetworkSystem {
    public budgetServerWork = false;

    public closeCode?: number;

    public constructor() {
        super([NetworkTransform], "ws://test");
    }

    protected onConnect(): void {}

    protected onDisconnect(code?: number): void {
        this.closeCode = code;
    }

    protected onNewEntity(): void {}

    protected onDeletedEntity(): void {}

    protected override shouldYieldServerWork(): boolean {
        return this.budgetServerWork;
    }
}

describe("client snapshot revisions", () => {
    it("resumes a large server snapshot across frame budgets", async () => {
        const originalWebSocket = globalThis.WebSocket;
        Object.assign(globalThis, { WebSocket: FakeBrowserWebSocket });
        const prefabName = "budgeted-client-replica-spec";
        PrefabManager.set(
            prefabName,
            new Entity({ components: [new Transform()] })
        );

        try {
            const manager = new EcsManager();
            const system = new RevisionClientNetworkSystem();
            system.budgetServerWork = true;
            await manager.addSystem(system);
            const socket = FakeBrowserWebSocket.instance!;
            socket.open();
            const snapshot = new NetworkSnapshot();
            snapshot.revision = 1;
            ["one", "two", "three"].forEach((id) => {
                snapshot.entities.set(
                    id,
                    new SerializedNetworkEntity(
                        id,
                        new Map(),
                        false,
                        [],
                        prefabName
                    )
                );
            });
            socket.receive(snapshot);

            system.loop([], []);
            expect(manager.entities.map(({ id }) => id)).to.include("one");
            expect(manager.entities.map(({ id }) => id)).not.to.include("two");
            system.loop([], []);
            expect(manager.entities.map(({ id }) => id)).to.include("two");
            expect(manager.entities.map(({ id }) => id)).not.to.include(
                "three"
            );
            expect(socket.sent).to.have.length(0);
            system.loop([], []);
            expect(manager.entities.map(({ id }) => id)).to.include("three");
            expect(socket.sent).to.deep.equal([CLIENT_READY]);
            socket.receive(snapshot);
            const next = new NetworkSnapshot();
            next.revision = 2;
            socket.receive(next);
            system.loop([], []);
            expect(socket.sent).to.deep.equal([CLIENT_READY]);
        } finally {
            Object.assign(globalThis, { WebSocket: originalWebSocket });
            FakeBrowserWebSocket.instance = undefined;
        }
    });

    it("sends commands with their movement during a partial world update", async () => {
        const originalWebSocket = globalThis.WebSocket;
        Object.assign(globalThis, { WebSocket: FakeBrowserWebSocket });

        try {
            const system = new RevisionClientNetworkSystem();
            const manager = new EcsManager();
            await manager.addSystem(system);
            const webSocket = FakeBrowserWebSocket.instance!;
            webSocket.open();

            const entity = new Entity({ id: "player" });
            const isNetworked = new IsNetworked("client");
            const networkTransform = new NetworkTransform();
            entity.addComponent(isNetworked);
            entity.addComponent(networkTransform);
            manager.addEntity(entity);

            const setup = new NetworkSnapshot();
            setup.revision = 1;
            setup.commands.push(new SetupCommand("client").serialize());
            webSocket.receive(setup);
            system.loop([[isNetworked, networkTransform]], [entity]);
            webSocket.sent.length = 0;

            networkTransform.serialize();
            const transform = entity.getComponent(Transform)!;
            system.budgetServerWork = true;
            const update = new NetworkSnapshot();
            update.revision = 2;
            ["one", "two", "three"].forEach((id) => {
                manager.createEntity({ id });
                update.entities.set(
                    id,
                    new SerializedNetworkEntity(id, new Map(), false, [])
                );
            });
            webSocket.receive(update);
            system.sendCommand(new SetupCommand("queued"));

            for (let x = 1; x <= 3; x++) {
                transform.setWorldPosition([x, 0, 0]);
                system.loop([[isNetworked, networkTransform]], [entity]);
                expect(webSocket.sent).to.have.length(x);
                const sent = JSON.parse(webSocket.sent[x - 1]);
                expect(sent.revision).to.equal(x);
                expect(sent.commands).to.have.length(x === 1 ? 1 : 0);
                expect(
                    sent.entities[0][1].components[0][1].data.position[0]
                ).to.equal(x);
            }
        } finally {
            Object.assign(globalThis, { WebSocket: originalWebSocket });
            FakeBrowserWebSocket.instance = undefined;
        }
    });

    it("increments payload revisions and replays movement newer than the server acknowledgement", async () => {
        const originalWebSocket = globalThis.WebSocket;
        Object.assign(globalThis, { WebSocket: FakeBrowserWebSocket });

        try {
            const system = new RevisionClientNetworkSystem();
            const manager = new EcsManager();
            await manager.addSystem(system);
            const webSocket = FakeBrowserWebSocket.instance!;
            webSocket.open();

            const entity = new Entity({ id: "player" });
            const isNetworked = new IsNetworked("client");
            const networkTransform = new NetworkTransform();
            entity.addComponent(isNetworked);
            entity.addComponent(networkTransform);
            manager.addEntity(entity);

            const setup = new NetworkSnapshot();
            setup.revision = 1;
            setup.commands.push(new SetupCommand("client").serialize());
            webSocket.receive(setup);
            await manager.addSystem(new ClientNetworkReceiveSystem(system));
            manager.findSystem(ClientNetworkReceiveSystem)!.loop([], []);
            expect(webSocket.sent).to.deep.equal([CLIENT_READY]);
            webSocket.sent.length = 0;

            networkTransform.deserialize({
                className: "NetworkTransform",
                data: {
                    position: [0, 0, 0],
                    rotation: [0, 0, 0, 1],
                    scale: [1, 1, 1],
                },
                updateTimestamp: -1,
                ownerId: "client",
            });

            const transform = entity.getComponent(Transform)!;
            transform.setWorldPosition([1, 0, 0]);
            system.loop([[isNetworked, networkTransform]], [entity]);
            expect(JSON.parse(webSocket.sent.at(-1)!).revision).to.equal(1);

            transform.setWorldPosition([2, 0, 0]);
            system.loop([[isNetworked, networkTransform]], [entity]);
            expect(JSON.parse(webSocket.sent.at(-1)!).revision).to.equal(2);

            // This movement is below the network dirty threshold and has not
            // been included in a client snapshot yet.
            transform.setWorldPosition([2.05, 0, 0]);

            const authoritative = new NetworkSnapshot();
            authoritative.revision = 2;
            authoritative.ackRevision = 1;
            authoritative.entities.set(
                entity.id,
                new SerializedNetworkEntity(
                    entity.id,
                    new Map([
                        [
                            "NetworkTransform",
                            {
                                className: "NetworkTransform",
                                data: {
                                    position: [0.5, 0, 0],
                                    rotation: [0, 0, 0, 1],
                                    scale: [1, 1, 1],
                                },
                                updateTimestamp: 999,
                            },
                        ],
                    ]),
                    false,
                    []
                )
            );

            webSocket.receive(authoritative);
            system.loop([[isNetworked, networkTransform]], [entity]);

            expect(transform.getWorldPosition()[0]).to.be.closeTo(
                1.55,
                0.00001
            );
            expect(webSocket.sent).to.have.length(2);
        } finally {
            Object.assign(globalThis, { WebSocket: originalWebSocket });
            FakeBrowserWebSocket.instance = undefined;
        }
    });

    it("discards queued snapshots without owning the application world", async () => {
        const originalWebSocket = globalThis.WebSocket;
        Object.assign(globalThis, { WebSocket: FakeBrowserWebSocket });
        const manager = new EcsManager();
        const system = new RevisionClientNetworkSystem();
        const prefabName = "client-session-replica-spec";
        PrefabManager.set(
            prefabName,
            new Entity({ components: [new Transform([3, 0, 0])] })
        );
        const local = manager.createEntity({
            id: "local",
            components: [new IsNetworked()],
        });
        function snapshot(revision: number, ...ids: string[]): NetworkSnapshot {
            const result = new NetworkSnapshot();
            result.revision = revision;
            ids.forEach((id) => {
                result.entities.set(
                    id,
                    new SerializedNetworkEntity(
                        id,
                        new Map(),
                        false,
                        [],
                        id === local.id ? undefined : prefabName
                    )
                );
            });
            return result;
        }
        try {
            await manager.addSystem(system);
            const socket = FakeBrowserWebSocket.instance!;
            socket.open();
            socket.receive(snapshot(1, "replica", local.id));
            system.loop([], []);
            const replica = Entity.findById(manager, "replica");
            expect(
                replica?.getComponent(Transform)?.getWorldPosition()[0]
            ).to.equal(3);
            socket.receive(snapshot(2, "queued"));
            socket.close(4001);
            expect(system.closeCode).to.equal(4001);
            socket.receive(snapshot(2, "late"));
            system.loop([], []);
            expect(manager.entities.map((entity) => entity.id)).to.have.members(
                [local.id, "replica"]
            );

            await system.start(manager);
            const nextSocket = FakeBrowserWebSocket.instance!;
            nextSocket.open();
            socket.close(); // Late event from the previous socket must not close this session.
            nextSocket.receive(snapshot(1, "new-replica"));
            system.loop([], []);
            const recreated = Entity.findById(manager, "new-replica");
            expect(
                recreated?.getComponent(Transform)?.getWorldPosition()[0]
            ).to.equal(3);
            await system.stop();
            expect(manager.entities.map((entity) => entity.id)).to.have.members(
                [local.id, "replica", "new-replica"]
            );
        } finally {
            await system.stop();
            Object.assign(globalThis, { WebSocket: originalWebSocket });
            FakeBrowserWebSocket.instance = undefined;
        }
    });
});
