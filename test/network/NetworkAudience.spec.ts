import { assert } from "chai";
import type { WebSocket } from "ws";
import {
    ClientHandler,
    EcsManager,
    Entity,
    IsNetworked,
    NetworkTransform,
    SerializedNetworkEntity,
    ServerNetworkSystem,
    Transform,
} from "../../src";
import NetworkSnapshot from "../../src/network/NetworkSnapshot";

const group = "trusted-account-group";

class AudienceClient extends ClientHandler {
    public join(groups: string[]) {
        this.setNetworkGroups(groups);
        this.onConnect();
    }
}

class AudienceServer extends ServerNetworkSystem {
    public constructor() {
        super([IsNetworked, NetworkTransform], AudienceClient);
    }

    public replicate(entity: Entity) {
        this.onLoop(
            [
                [
                    entity.getComponent(IsNetworked)!,
                    entity.getComponent(NetworkTransform),
                ],
            ],
            [entity],
            16
        );
    }

    public full(entity: Entity) {
        return this.serializeFullEntity(
            entity,
            entity.getComponents(this.allowedNetworkComponents)
        );
    }

    public delta(entity: Entity) {
        return this.serializeEntity(
            entity,
            entity.getComponents(this.allowedNetworkComponents)
        )!;
    }

    public connect(groups: string[] = []) {
        const frames: string[] = [];
        const socket = {
            on: () => socket,
            send: (frame: string) => frames.push(frame),
        } as unknown as WebSocket;
        const client = new AudienceClient(new EcsManager(), socket, this);
        client.join(groups);
        this.$clientHandlers.push(client);
        return {
            client,
            frames,
            latest: (entity: Entity) =>
                JSON.parse(
                    frames.at(-1)!,
                    NetworkSnapshot.reviver
                ).entities.get(entity.id)?.components,
        };
    }
}

function createSource() {
    const movement = new NetworkTransform();
    movement.ownerId = "write-owner";
    movement.scope = "private";
    const source = new Entity({
        components: [new Transform(), new IsNetworked(), movement],
    });
    return { source, movement, transform: source.getComponent(Transform)! };
}

function copySnapshot(
    snapshot: SerializedNetworkEntity
): SerializedNetworkEntity {
    return new SerializedNetworkEntity(
        snapshot.id,
        new Map(
            Array.from(snapshot.components, ([name, payload]) => [
                name,
                { ...payload },
            ])
        ),
        snapshot.isDestroyed,
        snapshot.tags
    );
}

describe("network audiences", () => {
    it("shares one revision for metadata and forced updates, ignoring equal assignments", () => {
        const server = new AudienceServer();
        const { source, movement } = createSource();
        const start = movement.networkUpdateRevision;
        server.delta(source);
        movement.ownerId = "write-owner";
        movement.scope = "private";
        movement.audience = "public";
        assert.equal(movement.networkUpdateRevision, start);
        assert.isUndefined(server.delta(source));

        movement.ownerId = "other";
        assert.equal(movement.networkUpdateRevision, start + 1);
        assert.equal(
            server.delta(source).components.get(NetworkTransform.name)?.ownerId,
            "other"
        );
        movement.scope = "public";
        assert.equal(movement.networkUpdateRevision, start + 2);
        assert.equal(
            server.delta(source).components.get(NetworkTransform.name)?.scope,
            "public"
        );
        const audience = { group };
        movement.audience = audience;
        assert.exists(server.delta(source));
        audience.group = "other";
        assert.deepEqual(movement.audience, { group });
        const copy = movement.audience;
        assert.isTrue(Reflect.set(copy, "group", "other"));
        assert.deepEqual(movement.audience, { group });
        movement.audience = { group };
        assert.equal(movement.networkUpdateRevision, start + 3);
        assert.isUndefined(server.delta(source));
        movement.audience = { group: "other" };
        assert.equal(movement.networkUpdateRevision, start + 4);
        assert.exists(server.delta(source));
        const timestamp = movement.updateTimestamp;
        movement.requestNetworkUpdate();
        movement.scope = "private";
        assert.equal(movement.networkUpdateRevision, start + 6);
        assert.exists(server.delta(source));
        assert.isAbove(movement.updateTimestamp ?? -1, timestamp ?? -1);
        assert.isUndefined(server.delta(source));
    });

    it("republishes restored metadata without a transform change", () => {
        const server = new AudienceServer();
        const { source, movement } = createSource();
        server.delta(source);
        const snapshot = movement.serialize(true);
        movement.deserialize({
            ...snapshot,
            ownerId: "restored",
            scope: "public",
        });
        const restored = server
            .delta(source)
            .components.get(NetworkTransform.name)!;
        assert.equal(restored.ownerId, "restored");
        assert.equal(restored.scope, "public");
        assert.isUndefined(server.delta(source));
    });

    it("filters initial and delta payloads and republishes unchanged data on an audience change", () => {
        const server = new AudienceServer();
        const { source, movement, transform } = createSource();
        movement.audience = { group };
        server.replicate(source);

        const observer = server.connect();
        const member = server.connect([group]);
        server.replicate(source);

        assert.isTrue(observer.latest(source).has(IsNetworked.name));
        assert.isFalse(observer.latest(source).has(NetworkTransform.name));
        const first = member.latest(source).get(NetworkTransform.name);
        assert.equal(first.ownerId, "write-owner");
        assert.equal(first.scope, "private");
        assert.deepEqual(first.data.position, [0, 0, 0]);

        transform.setPosition([2, 0, 0]);
        server.replicate(source);
        assert.lengthOf(observer.frames, 1);
        assert.deepEqual(
            member.latest(source).get(NetworkTransform.name).data.position,
            [2, 0, 0]
        );

        movement.audience = "public";
        server.replicate(source);
        assert.lengthOf(observer.frames, 2);
        assert.deepEqual(
            observer.latest(source).get(NetworkTransform.name).data.position,
            [2, 0, 0]
        );
        assert.notInclude(
            [...observer.frames, ...member.frames].join(""),
            group
        );
        assert.notInclude(JSON.stringify(server.full(source)), group);
    });

    it("isolates pending merges and checks current policy again before sending", () => {
        const server = new AudienceServer();
        const { source, movement, transform } = createSource();
        const member = server.connect([group]);
        const observer = server.connect();
        const shared = server.delta(source);
        observer.client.sendEntity(shared);
        member.client.sendEntity(shared);

        transform.setPosition([5, 0, 0]);
        member.client.sendEntity(server.delta(source));
        assert.deepEqual(
            shared.components.get(NetworkTransform.name)?.data.position,
            [0, 0, 0]
        );

        movement.audience = { group };
        observer.client.updateClient();
        member.client.updateClient();
        assert.isTrue(observer.latest(source).has(IsNetworked.name));
        assert.isFalse(observer.latest(source).has(NetworkTransform.name));
        assert.deepEqual(
            member.latest(source).get(NetworkTransform.name).data.position,
            [5, 0, 0]
        );
    });

    it("uses the live audience for copied full snapshots before the source enters the ECS", () => {
        const server = new AudienceServer();
        const { source, movement } = createSource();
        movement.audience = { group };
        const full = server.full(source)!;
        const observer = server.connect();
        const member = server.connect([group]);
        observer.client.sendEntity(copySnapshot(full));
        member.client.sendEntity(copySnapshot(full));
        observer.client.updateClient();
        member.client.updateClient();

        assert.isFalse(observer.latest(source).has(NetworkTransform.name));
        assert.deepEqual(
            member.latest(source).get(NetworkTransform.name),
            JSON.parse(
                JSON.stringify(full.components.get(NetworkTransform.name))
            )
        );
    });

    it("accepts only the sending server's provenance, independently of other serializers", () => {
        const firstServer = new AudienceServer();
        const secondServer = new AudienceServer();
        const { source, movement, transform } = createSource();
        movement.audience = { group };
        const first = firstServer.full(source)!;

        transform.setPosition([3, 0, 0]);
        secondServer.full(source);
        const firstMember = firstServer.connect([group]);
        firstMember.client.sendEntity(copySnapshot(first));
        firstMember.client.updateClient();
        assert.deepEqual(
            firstMember.latest(source)?.get(NetworkTransform.name)?.data
                .position,
            [0, 0, 0]
        );

        transform.setPosition([0, 0, 0]);
        secondServer.full(source);
        const secondMember = secondServer.connect([group]);
        secondMember.client.sendEntity(copySnapshot(first));
        secondMember.client.updateClient();
        assert.isUndefined(secondMember.latest(source));
    });

    it("rejects a JSON round trip even for a subclass admitted by the base allowlist", () => {
        class DerivedTransform extends NetworkTransform {}
        const server = new AudienceServer();
        const movement = new DerivedTransform();
        movement.audience = { group };
        const source = new Entity({
            components: [new Transform(), new IsNetworked(), movement],
        });
        const full = server.full(source)!;
        assert.isTrue(full.components.has(DerivedTransform.name));

        const roundTrip = JSON.parse(JSON.stringify(full));
        const other = new Entity();
        const untrusted = new SerializedNetworkEntity(
            other.id,
            new Map(roundTrip.components),
            false,
            []
        );
        const observer = server.connect();
        observer.client.sendEntity(untrusted);
        observer.client.updateClient();
        assert.isUndefined(observer.latest(other));

        const member = server.connect([group]);
        member.client.sendEntity(
            new SerializedNetworkEntity(
                source.id,
                new Map(roundTrip.components),
                false,
                []
            )
        );
        member.client.updateClient();
        assert.isUndefined(member.latest(source));

        const trustedMember = server.connect([group]);
        trustedMember.client.sendEntity(copySnapshot(full));
        trustedMember.client.updateClient();
        assert.isTrue(trustedMember.latest(source).has(DerivedTransform.name));
    });

    it("rechecks copied deltas against current visibility and drops replaced components", () => {
        const server = new AudienceServer();
        const { source, movement, transform } = createSource();
        const observer = server.connect();
        const member = server.connect([group]);
        server.replicate(source);

        transform.setPosition([7, 0, 0]);
        const copiedDelta = copySnapshot(server.delta(source));
        observer.client.sendEntity(copiedDelta);
        member.client.sendEntity(copiedDelta);
        movement.audience = { group };
        observer.client.updateClient();
        member.client.updateClient();
        assert.lengthOf(observer.frames, 1);
        assert.deepEqual(
            member.latest(source).get(NetworkTransform.name).data.position,
            [7, 0, 0]
        );

        transform.setPosition([8, 0, 0]);
        const stale = copySnapshot(server.delta(source));
        member.client.sendEntity(stale);
        source.removeComponent(NetworkTransform);
        source.addComponent(new NetworkTransform());
        member.client.updateClient();
        assert.lengthOf(member.frames, 2);

        const newObserver = server.connect();
        newObserver.client.sendEntity(copySnapshot(stale));
        newObserver.client.updateClient();
        assert.isUndefined(
            newObserver.latest(source)?.get(NetworkTransform.name)
        );
    });

    it("rejects mismatched component names in constructed snapshots", () => {
        const server = new AudienceServer();
        const { source, movement } = createSource();
        movement.audience = { group };
        const snapshot = copySnapshot(server.full(source)!);
        const payload = snapshot.components.get(NetworkTransform.name)!;
        snapshot.components.delete(NetworkTransform.name);
        snapshot.components.set("PublicAlias", payload);

        const observer = server.connect([group]);
        observer.client.sendEntity(snapshot);
        observer.client.updateClient();
        assert.isTrue(observer.latest(source).has(IsNetworked.name));
        assert.isFalse(observer.latest(source).has("PublicAlias"));
    });

    it("keeps the newest delta when an older group capture or invalid payload arrives last", () => {
        const server = new AudienceServer();
        const { source, movement, transform } = createSource();
        const observer = server.connect([group]);
        movement.audience = { group };
        const old = copySnapshot(server.full(source)!);
        transform.setPosition([12, 0, 0]);
        movement.audience = "public";
        const latest = server.delta(source);
        const invalid = copySnapshot(latest);
        invalid.components.get(NetworkTransform.name)!.data = {
            position: [99, 0, 0],
        };
        observer.client.sendEntity(latest);
        observer.client.sendEntity(invalid);
        observer.client.sendEntity(old);
        observer.client.updateClient();
        assert.deepEqual(
            observer.latest(source)?.get(NetworkTransform.name)?.data.position,
            [12, 0, 0]
        );
    });

    it("preserves current metadata across full and delta snapshots with unchanged data", () => {
        const server = new AudienceServer();
        const { source, movement } = createSource();
        movement.audience = { group };
        server.replicate(source);
        const old = server.full(source)!;
        const observer = server.connect();
        movement.ownerId = "new-owner";
        movement.audience = "public";
        const currentFull = server.full(source)!;
        const currentDelta = server.delta(source);
        observer.client.sendEntity(currentFull);
        observer.client.sendEntity(currentDelta);
        observer.client.sendEntity(old);
        observer.client.updateClient();
        assert.deepEqual(
            observer.latest(source)?.get(NetworkTransform.name)?.data.position,
            [0, 0, 0]
        );
        assert.equal(
            observer.latest(source)?.get(NetworkTransform.name)?.ownerId,
            "new-owner"
        );

        const joiner = server.connect();
        server.full(source);
        joiner.client.sendEntity(currentFull);
        joiner.client.updateClient();
        assert.equal(
            joiner.latest(source)?.get(NetworkTransform.name)?.ownerId,
            "new-owner"
        );
    });

    it("detaches captured data from live state and protects it from shallow-copy mutation", () => {
        const backing = {
            position: [1, 0, 0] as [number, number, number],
            rotation: [0, 0, 0, 1] as [number, number, number, number],
            scale: [1, 1, 1] as [number, number, number],
        };
        class SharedTransform extends NetworkTransform {
            public override write() {
                return backing;
            }
        }
        const server = new AudienceServer();
        const source = new Entity({ components: [new SharedTransform()] });
        const snapshot = server.full(source)!;
        const copy = copySnapshot(snapshot);
        const payload = copy.components.get(SharedTransform.name)!;
        Reflect.set(payload.data.position, 0, 99);
        payload.ownerId = "tampered-owner";
        backing.position[0] = 15;

        const observer = server.connect();
        observer.client.sendEntity(copy);
        observer.client.updateClient();
        const received = observer.latest(source)?.get(SharedTransform.name);
        assert.deepEqual(received?.data.position, [1, 0, 0]);
        assert.equal(received?.ownerId, "*");
        assert.deepEqual(backing.position, [15, 0, 0]);
    });

    it("sends a tombstone without any previously staged payload", () => {
        const server = new AudienceServer();
        const { source } = createSource();
        const observer = server.connect();
        const full = server.full(source)!;
        observer.client.sendEntity(full);
        full.isDestroyed = true;
        observer.client.sendEntity(full);
        observer.client.updateClient();

        const entity = JSON.parse(
            observer.frames[0],
            NetworkSnapshot.reviver
        ).entities.get(source.id);
        assert.isTrue(entity.isDestroyed);
        assert.equal(entity.components.size, 0);
        assert.isTrue(full.components.has(NetworkTransform.name));
    });
});
