import { assert } from "chai";
import {
    AoiServerNetworkSystem,
    AoiClientHandler,
    EcsManager,
    IsNetworked,
    NetworkTransform,
    Transform,
    type NetworkRow,
} from "../../src";

class Server extends AoiServerNetworkSystem {
    public override async onStart() {}
}

describe("ECS network rows", () => {
    it("serializes only the supplied components for a manual snapshot", () => {
        const server = new Server([NetworkTransform], AoiClientHandler);
        const marker = new IsNetworked();
        const movement = new NetworkTransform();
        const entity = new EcsManager().createEntity({
            components: [marker, movement],
        });
        const snapshot = server.serializeFullEntity(entity, [movement]);
        assert.deepEqual(
            [...snapshot!.components.keys()],
            [NetworkTransform.name]
        );
        assert.isUndefined(server.serializeFullEntity(entity, []));
    });

    it("reuses the ECS row on ticks and picks up late network components", async () => {
        const ecs = new EcsManager();
        const server = new Server(
            [NetworkTransform, IsNetworked, NetworkTransform],
            AoiClientHandler
        );
        await ecs.addSystem(server);
        const marker = new IsNetworked();
        const entity = ecs.createEntity({
            components: [marker, new Transform()],
        });
        const group = ecs.ecsGroups.get(server.filter)!;
        let lookups = 0;
        const getComponents = entity.getComponents.bind(entity);
        entity.getComponents = (filter) => {
            lookups++;
            return getComponents(filter);
        };
        const tick = () => {
            const before = lookups;
            server.loop(group.components as NetworkRow[], group.entities);
            assert.equal(lookups, before, "no lookup during replication");
        };
        assert.deepEqual(group.components[0], [marker, undefined]);
        tick();
        const movement = new NetworkTransform();
        entity.addComponent(movement);
        assert.equal(lookups, 1);
        tick();
        assert.isTrue(
            server.gameState.entities
                .get(entity.id)!
                .components.has(NetworkTransform.name)
        );
        entity.removeComponent(NetworkTransform);
        assert.equal(lookups, 2);
        tick();
        assert.isUndefined(group.components[0][1]);
        const next = new NetworkTransform();
        entity.addComponent(next);
        assert.equal(lookups, 3);
        tick();
        assert.strictEqual(group.components[0][1], next);
    });
});
