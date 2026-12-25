import { assert } from "chai";
import { EcsManager, System, Transform } from "../../src";
import Counter from "../components/CounterComponent";
import CounterSubclass from "./components/CounterComponentSubclass";
import Empty from "./components/EmptyComponent";

type Row = [Transform, Counter?, Empty?];

class OptionalSystem extends System<Row> {
    entries = 0;

    exits = 0;

    rows: Row[] = [];

    constructor(required = [Transform]) {
        super({ required, optional: [Counter, Empty] });
    }

    public override onEntityEligible() {
        this.entries++;
    }

    public override onEntityNoLongerEligible() {
        this.exits++;
    }

    protected onLoop(rows: Row[]) {
        this.rows = rows;
    }
}

describe("optional ECS components", () => {
    it("preserves legacy lookup keys and isolates optional queries sharing that key", async () => {
        const ecs = new EcsManager();
        const key = [Transform];
        class Legacy extends System<[Transform]> {
            constructor() {
                super(key);
            }

            protected onLoop() {}
        }
        const system = new OptionalSystem(key);
        await ecs.addSystem(new Legacy());
        await ecs.addSystem(system);
        const pose = new Transform();
        const counter = new Counter();
        ecs.createEntity({ components: [pose, counter] });
        assert.deepEqual(ecs.ecsGroups.get(key)?.components, [[pose]]);
        assert.deepEqual(ecs.ecsGroups.get(system.filter)?.components, [
            [pose, counter, undefined],
        ]);
    });

    it("keeps slots stable through additions, replacement, removal and re-entry", async () => {
        const ecs = new EcsManager();
        const pose = new Transform();
        const empty = new Empty();
        const entity = ecs.createEntity({ components: [pose, empty] });
        const system = new OptionalSystem();
        await ecs.addSystem(system);
        const group = ecs.ecsGroups.get(system.filter)!;
        system.loop(group.components as Row[], group.entities);
        assert.deepEqual(system.rows[0], [pose, undefined, empty]);
        const counter = new CounterSubclass();
        entity.addComponent(counter);
        assert.strictEqual(system.rows[0][1], counter);
        entity.removeComponent(Counter);
        assert.isUndefined(system.rows[0][1]);
        const next = new Counter();
        entity.addComponent(next);
        entity.removeComponent(Empty);
        assert.strictEqual(system.rows[0][1], next);
        assert.isUndefined(system.rows[0][2]);
        assert.equal(system.entries, 1);
        assert.equal(system.exits, 0);
        entity.removeComponent(Transform);
        assert.equal(system.exits, 1);
        assert.isEmpty(system.rows);
        entity.addComponent(pose);
        assert.equal(system.entries, 2);
        assert.strictEqual(system.rows[0][1], next);
        entity.destroy();
        assert.isEmpty(system.rows);
    });

    it("tracks entities created after registration and updates rows during eligibility", async () => {
        const ecs = new EcsManager();
        const system = new OptionalSystem();
        const empty = new Empty();
        system.onEntityEligible = () => {
            empty.entity?.addComponent(new Counter());
        };
        await ecs.addSystem(system);
        const entity = ecs.createEntity({
            components: [empty, new Transform()],
        });
        const group = ecs.ecsGroups.get(system.filter)!;
        assert.lengthOf(group.components, 1);
        assert.instanceOf(group.components[0][1], Counter);
        assert.strictEqual(group.components[0][2], empty);
        entity.removeComponent(Empty);
        assert.isUndefined(group.components[0][2]);
    });
});
