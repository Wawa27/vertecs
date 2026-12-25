import { expect } from "chai";
import type { WebSocket } from "ws";
import { Component, EcsManager, Entity } from "../../src/core";
import SerializedNetworkEntity from "../../src/network/SerializedNetworkEntity";
import NetworkSnapshot, {
    CLIENT_READY,
} from "../../src/network/NetworkSnapshot";
import NetworkComponent, {
    type DeepReadonly,
} from "../../src/network/network.component";
import ClientHandler from "../../src/network/server/ClientHandler";
import ServerNetworkSystem from "../../src/network/server/ServerNetworkSystem";

class FakeWebSocket {
    readonly sent: string[] = [];

    readonly #listeners = new Map<string, ((data: string) => void)[]>();

    public on(event: string, listener: (data: string) => void): this {
        const listeners = this.#listeners.get(event) ?? [];
        listeners.push(listener);
        this.#listeners.set(event, listeners);
        return this;
    }

    public send(data: string): void {
        this.sent.push(data);
    }

    public receive(snapshot: NetworkSnapshot | string): void {
        const raw =
            typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot);
        this.#listeners.get("message")?.forEach((listener) => listener(raw));
    }
}

class RevisionNetworkComponent extends NetworkComponent<{ value: number }> {
    public value = 0;

    public constructor() {
        super();
    }

    public accept(): boolean {
        return true;
    }

    public read(data: { value: number }): void {
        this.value = data.value;
    }

    public write(): { value: number } {
        return { value: this.value };
    }

    public isDirty(lastData: DeepReadonly<{ value: number }>): boolean {
        return this.value !== lastData.value;
    }

    public clone(): Component {
        return new RevisionNetworkComponent();
    }
}

function createHandler() {
    const webSocket = new FakeWebSocket();
    const server = new ServerNetworkSystem(
        [RevisionNetworkComponent],
        ClientHandler
    );
    const handler = new ClientHandler(
        new EcsManager(),
        webSocket as unknown as WebSocket,
        server
    );
    const component = new RevisionNetworkComponent();
    const entity = new Entity({ id: "entity", components: [component] });
    const createSnapshot = (value: number) => {
        component.value = value;
        component.updateTimestamp = value;
        return server.serializeFullEntity(entity, [component])!;
    };
    return { handler, webSocket, createSnapshot };
}

describe("WebSocket delivery", () => {
    it("signals client readiness once per connection after sending a snapshot", () => {
        class Handler extends ClientHandler {
            public calls = 0;

            protected override onClientReady(): void {
                this.calls++;
            }
        }

        const server = new ServerNetworkSystem([], Handler);
        for (let i = 0; i < 2; i++) {
            const socket = new FakeWebSocket();
            const handler = new Handler(
                new EcsManager(),
                socket as unknown as WebSocket,
                server
            );
            socket.receive(CLIENT_READY);
            handler.updateClient();
            expect(handler.calls).to.equal(0);
            socket.receive(CLIENT_READY);
            socket.receive(CLIENT_READY);
            expect(handler.calls).to.equal(1);
        }
    });

    it("sends a live replica when a player rejoins within the removal tick", () => {
        const { handler, webSocket, createSnapshot } = createHandler();
        const removed = createSnapshot(1);
        removed.isDestroyed = true;
        handler.sendEntity(removed);
        handler.sendEntity(createSnapshot(2));
        handler.updateClient();
        const entity = JSON.parse(
            webSocket.sent[0],
            NetworkSnapshot.reviver
        ).entities.get("entity");
        expect(entity.isDestroyed).to.equal(false);
        expect(
            entity.components.get(RevisionNetworkComponent.name).data.value
        ).to.equal(2);
    });

    it("acknowledges each processed client revision and ignores duplicates", () => {
        const webSocket = new FakeWebSocket();
        const server = new ServerNetworkSystem(
            [RevisionNetworkComponent],
            ClientHandler
        );
        const handler = new ClientHandler(
            new EcsManager(),
            webSocket as unknown as WebSocket,
            server
        );
        const component = new RevisionNetworkComponent();
        handler.clientEntity.addComponent(component);

        const clientSnapshot = new NetworkSnapshot();
        clientSnapshot.revision = 1;
        clientSnapshot.entities.set(
            handler.clientEntity.id,
            new SerializedNetworkEntity(
                handler.clientEntity.id,
                new Map([
                    [
                        RevisionNetworkComponent.name,
                        {
                            className: RevisionNetworkComponent.name,
                            data: { value: 1 },
                            updateTimestamp: -1,
                        },
                    ],
                ]),
                false,
                []
            )
        );

        webSocket.receive(clientSnapshot);
        handler.processClientSnapshot();
        handler.updateClient();

        expect(component.value).to.equal(1);
        expect(handler.lastProcessedClientRevision).to.equal(1);
        expect(JSON.parse(webSocket.sent.at(-1)!).ackRevision).to.equal(1);

        clientSnapshot.entities
            .get(handler.clientEntity.id)!
            .components.get(RevisionNetworkComponent.name)!.data.value = 2;
        webSocket.receive(clientSnapshot);
        handler.processClientSnapshot();

        expect(component.value).to.equal(1);
        expect(handler.lastProcessedClientRevision).to.equal(1);
    });

    it("timestamps a revision when it is finalized", () => {
        const originalNow = Date.now;
        let now = 100;
        Date.now = () => now;

        try {
            const { handler, webSocket, createSnapshot } = createHandler();
            handler.sendEntity(createSnapshot(20));

            now = 200;
            handler.updateClient();

            expect(JSON.parse(webSocket.sent[0]).timestamp).to.equal(200);
        } finally {
            Date.now = originalNow;
        }
    });

    it("sends each revision once without client acknowledgements", () => {
        const { handler, webSocket, createSnapshot } = createHandler();
        handler.sendEntity(createSnapshot(20));
        handler.updateClient();
        handler.updateClient();
        handler.sendEntity(createSnapshot(21));
        handler.updateClient();
        handler.updateClient();

        const frames = webSocket.sent.map((data) => JSON.parse(data));
        expect(frames.map((frame) => frame.revision)).to.deep.equal([1, 2]);
        expect(frames[1].entities[0][1].components[0][1].data.value).to.equal(
            21
        );
    });
});
