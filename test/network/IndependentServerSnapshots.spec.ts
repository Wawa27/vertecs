import { assert } from "chai";
import {
    Entity,
    NetworkTransform,
    ServerNetworkSystem,
    Transform,
} from "../../src";
import SerializableCounter from "../components/SerializableCounter";
import NetworkCounter from "./components/NetworkCounter";
import TestClientHandler from "./systems/TestClientHandler";

class TestServerNetworkSystem extends ServerNetworkSystem {
    public constructor() {
        super([NetworkTransform], TestClientHandler);
    }

    public snapshot(entity: Entity) {
        return this.serializeEntity(
            entity,
            entity.getComponents(this.allowedNetworkComponents)
        );
    }
}

class MixedComponentServerNetworkSystem extends ServerNetworkSystem {
    public constructor() {
        super([NetworkTransform, SerializableCounter], TestClientHandler);
    }

    public snapshot(entity: Entity) {
        return this.serializeEntity(
            entity,
            entity.getComponents(this.allowedNetworkComponents)
        );
    }
}

describe("independent server snapshots", () => {
    it("skips stable revisions while preserving forced sends, permissions and the fallback", () => {
        class Counter extends NetworkCounter {
            token: number | undefined = 0;

            checks = 0;

            public override isDirty() {
                this.checks++;
                return false;
            }

            public override get revision() {
                return this.token;
            }
        }
        class Server extends ServerNetworkSystem {
            public delta(counter: Counter) {
                return this.serializeComponent(counter);
            }
        }
        const server = new Server([Counter], TestClientHandler);
        const entity = new Entity({ components: [new Counter()] });
        const counter = entity.getComponent(Counter)!;
        const initial = server.delta(counter)!;
        assert.notProperty(initial, "revision");
        assert.notProperty(initial, "checkedRevision");
        assert.isUndefined(server.delta(counter));
        assert.equal(counter.checks, 0);
        counter.requestNetworkUpdate();
        assert.exists(server.delta(counter));
        counter.audience = { group: "private" };
        assert.exists(server.delta(counter));
        assert.equal(counter.checks, 0);
        counter.token = 1;
        assert.isUndefined(server.delta(counter));
        assert.isUndefined(server.delta(counter));
        assert.equal(counter.checks, 1);
        counter.token = undefined;
        assert.isUndefined(server.delta(counter));
        assert.isUndefined(server.delta(counter));
        assert.equal(counter.checks, 3);
    });

    it("keeps per-server thresholds after small movements and notices parent edits", () => {
        const game = new TestServerNetworkSystem();
        const editor = new TestServerNetworkSystem();
        const network = new NetworkTransform();
        const entity = new Entity({ components: [network] });
        const transform = entity.getComponent(Transform)!;
        const parent = new Transform();
        transform.parent = parent;
        let checks = 0;
        const compare = network.isDirty.bind(network);
        network.isDirty = (data) => {
            checks++;
            return compare(data);
        };
        game.snapshot(entity);
        assert.isUndefined(game.snapshot(entity));
        assert.equal(checks, 0);
        transform.position[0] = 0.06;
        assert.isUndefined(game.snapshot(entity));
        editor.snapshot(entity);
        assert.isUndefined(game.snapshot(entity));
        assert.equal(checks, 1);
        transform.position[0] = 0.12;
        assert.exists(game.snapshot(entity));
        assert.isUndefined(editor.snapshot(entity));
        parent.position[0] = 1;
        assert.exists(game.snapshot(entity));
        assert.exists(editor.snapshot(entity));
        entity.removeComponent(Transform);
        entity.addComponent(new Transform([3, 0, 0]));
        assert.exists(game.snapshot(entity));
    });

    it("includes full metadata without consuming pending movement deltas", () => {
        const entity = new Entity();
        const network = new NetworkTransform();
        network.ownerId = "player";
        entity.addComponent(network);
        const server = new TestServerNetworkSystem();
        server.snapshot(entity);
        const full = () =>
            server
                .serializeFullEntity(
                    entity,
                    entity.getComponents(server.allowedNetworkComponents)
                )
                ?.components.get("NetworkTransform");
        assert.equal(full()?.ownerId, "player");
        assert.isUndefined(server.snapshot(entity));
        entity.getComponent(Transform)!.setWorldPosition([10, 0, 0]);
        assert.deepEqual(full()?.data.position, [10, 0, 0]);
        assert.deepEqual(
            server.snapshot(entity)?.components.get("NetworkTransform")?.data
                .position,
            [10, 0, 0]
        );
        assert.isUndefined(server.snapshot(entity));
    });

    it("tracks dirty updates independently per server", () => {
        const entity = new Entity();
        const networkTransform = new NetworkTransform();
        entity.addComponent(networkTransform);

        const transform = entity.getComponent(Transform)!;
        const gameServer = new TestServerNetworkSystem();
        const editorServer = new TestServerNetworkSystem();

        assert.exists(gameServer.snapshot(entity));
        assert.exists(editorServer.snapshot(entity));
        assert.isUndefined(gameServer.snapshot(entity));
        assert.isUndefined(editorServer.snapshot(entity));

        transform.setWorldPosition([10, 0, 0]);

        const gameMovement = gameServer.snapshot(entity);
        const editorMovement = editorServer.snapshot(entity);

        assert.deepEqual(
            gameMovement?.components.get("NetworkTransform")?.data.position,
            [10, 0, 0]
        );
        assert.deepEqual(
            editorMovement?.components.get("NetworkTransform")?.data.position,
            [10, 0, 0]
        );
        assert.isUndefined(gameServer.snapshot(entity));
        assert.isUndefined(editorServer.snapshot(entity));
    });

    it("tracks metadata independently per server", () => {
        const entity = new Entity();
        const networkTransform = new NetworkTransform();
        entity.addComponent(networkTransform);

        const gameServer = new TestServerNetworkSystem();
        const editorServer = new TestServerNetworkSystem();

        gameServer.snapshot(entity);
        editorServer.snapshot(entity);
        networkTransform.ownerId = "player-1";

        const gameSnapshot = gameServer.snapshot(entity);
        const editorSnapshot = editorServer.snapshot(entity);

        assert.equal(
            gameSnapshot?.components.get("NetworkTransform")?.ownerId,
            "player-1"
        );
        assert.equal(
            editorSnapshot?.components.get("NetworkTransform")?.ownerId,
            "player-1"
        );
    });

    it("ignores serializable components without a network contract", () => {
        const entity = new Entity();
        entity.addComponent(new NetworkTransform());
        entity.addComponent(new SerializableCounter());

        const server = new MixedComponentServerNetworkSystem();
        const initialSnapshot = server.snapshot(entity);

        assert.exists(initialSnapshot?.components.get("NetworkTransform"));
        assert.notExists(
            initialSnapshot?.components.get("SerializableCounter")
        );
        assert.doesNotThrow(() => server.snapshot(entity));
    });
});
