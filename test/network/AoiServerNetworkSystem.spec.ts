import { assert } from "chai";
import type { WebSocket } from "ws";
import {
    AoiClientHandler,
    AoiServerNetworkSystem,
    Command,
    EcsManager,
    IsNetworked,
    SetupCommand,
    Transform,
} from "../../src";

class TestServer extends AoiServerNetworkSystem {
    public override async onStart(): Promise<void> {}

    public connect(ecs: EcsManager) {
        const socket = { on: () => undefined } as unknown as WebSocket;
        const client = new AoiClientHandler(ecs, socket, this);
        this.$clientHandlers.push(client);
        const sent: Command[] = [];
        client.sendCommand = (command) => sent.push(command);
        return { client, sent };
    }
}

describe("broadcastToObservers", () => {
    it("uses AOI without requiring positions and leaves global broadcasts unchanged", async () => {
        const ecs = new EcsManager();
        const server = new TestServer([], AoiClientHandler);
        await ecs.addSystem(server);
        const target = ecs.createEntity({ components: [new IsNetworked()] });
        const a = server.connect(ecs);
        const b = server.connect(ecs);
        a.client.updateRelevance([target.id]);
        const command = new SetupCommand("local");
        server.broadcastToObservers(target.id, command, 50);
        server.broadcastToObservers(target.id, command);
        assert.deepEqual(a.sent, [command]);
        assert.isEmpty(b.sent);
        target.destroy();
        server.broadcastToObservers(target.id, command);
        assert.lengthOf(a.sent, 1);
        server.broadcastCommand(command);
        assert.lengthOf(a.sent, 2);
        assert.lengthOf(b.sent, 1);
    });

    it("requires both relevance and inclusive world distance at send time", async () => {
        const ecs = new EcsManager();
        const server = new TestServer([], AoiClientHandler);
        await ecs.addSystem(server);
        const target = ecs.createEntity({
            components: [new IsNetworked(), new Transform([10, 0, 0])],
        });
        const position = new Transform([10, 30, 40]);
        const a = server.connect(ecs);
        a.client.observerEntity = ecs.createEntity({ components: [position] });
        const b = server.connect(ecs);
        b.client.clientEntity.addComponent(new Transform([10, 0, 0]));
        const c = server.connect(ecs);
        a.client.updateRelevance([target.id]);
        c.client.updateRelevance([target.id]);
        const command = new SetupCommand("nearby");
        server.broadcastToObservers(target.id, command, 50);
        assert.lengthOf(a.sent, 1);
        assert.isEmpty(b.sent);
        assert.isEmpty(c.sent);
        position.setPosition([10, 30, 40.1]);
        server.broadcastToObservers(target.id, command, 50);
        assert.lengthOf(a.sent, 1);
        position.setPosition([10, 0, 0]);
        [-1, NaN, Infinity].forEach((invalid) =>
            server.broadcastToObservers(target.id, command, invalid)
        );
        assert.lengthOf(a.sent, 1);
        server.broadcastToObservers(target.id, command, 0);
        assert.lengthOf(a.sent, 2);
        a.client.updateRelevance([]);
        server.broadcastToObservers(target.id, command, 50);
        assert.lengthOf(a.sent, 2);
    });
});
