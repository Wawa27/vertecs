import { assert } from "chai";
import { Mesh, MeshBasicMaterial, Quaternion, Vector3 } from "three";
import { Vec3 } from "ts-gl-matrix";
import {
    EcsManager,
    Entity,
    ParticleComponent,
    ParticleEmitterComponent,
    ParticleSystem,
    ThreeObject3DComponent,
    Transform,
    type ParticleOptions,
} from "../../src";
import { ParticleEmitterSystem } from "../../src/particles/particle.system";

class TestParticles extends ParticleSystem {
    public tick(ms: number) {
        const group = this.ecsManager!.ecsGroups.get(this.filter)!;
        this.onLoop(
            group.components as [
                ParticleComponent,
                Transform,
                ThreeObject3DComponent,
            ][],
            group.entities,
            ms
        );
    }
}
const base = {
    startScale: 1,
    endScale: 1,
    lifeTime: 1000,
    timeAlive: 0,
    colors: [],
};
async function setup(options: ParticleOptions) {
    const ecs = new EcsManager();
    const system = new TestParticles();
    await ecs.addSystem(system);
    const particle = new ParticleComponent(options);
    const transform = new Transform();
    const mesh = new Mesh(undefined, new MeshBasicMaterial());
    ecs.createEntity({
        components: [particle, transform, new ThreeObject3DComponent(mesh)],
    });
    return { system, particle, transform, mesh };
}

describe("ParticleSystem", () => {
    it("keeps per-tick displacement and material opacity for legacy particles", async () => {
        const { system, transform, mesh } = await setup({
            ...base,
            getDirection: () => new Vec3(1, 0, 0),
        });
        mesh.material.opacity = 0.4;
        system.tick(12);
        system.tick(30);
        assert.equal(transform.position[0], 2);
        assert.equal(mesh.material.opacity, 0.4);
    });

    it("applies gravity, rotates local Y along the velocity and fades", async () => {
        const { system, transform, particle, mesh } = await setup({
            ...base,
            getVelocity: () => new Vec3(2, 4, 0),
            gravity: 8,
            alignToVelocity: true,
            endOpacity: 0,
        });
        system.tick(500);
        assert.deepEqual(Array.from(transform.position), [1, 1, 0]);
        assert.equal(particle.velocity![1], 0);
        const axis = new Vector3(0, 1, 0).applyQuaternion(
            new Quaternion().fromArray(transform.rotation)
        );
        assert.closeTo(axis.x, 1, 1e-6);
        assert.equal(mesh.material.opacity, 0.5);
        assert.isTrue(mesh.material.transparent);
    });

    it("integrates drag and stretched motion independently of tick size", async () => {
        const options = {
            ...base,
            getVelocity: () => new Vec3(10, 0, 0),
            gravity: 4,
            drag: 2,
            stretchMs: 50,
        };
        const a = await setup(options);
        const b = await setup(options);
        a.system.tick(500);
        for (let i = 0; i < 50; i++) b.system.tick(10);
        const v = 10 * Math.exp(-1);
        assert.closeTo(a.particle.velocity![0], v, 1e-6);
        assert.closeTo(a.transform.position[0], (10 - v) / 2 - v * 0.025, 1e-6);
        assert.closeTo(
            a.transform.scaling[1],
            1 + 0.025 * Math.hypot(v, 2 * (1 - Math.exp(-1))),
            1e-6
        );
        for (let i = 0; i < 3; i++)
            assert.closeTo(
                a.transform.position[i],
                b.transform.position[i],
                1e-5
            );
    });

    it("resamples velocity for each clone and handles zero speed", async () => {
        const source = new Vec3();
        const { system, particle, transform } = await setup({
            ...base,
            getVelocity: () => source,
            stretchMs: 30,
        });
        system.tick(20);
        assert.deepEqual(Array.from(transform.rotation), [0, 0, 0, 1]);
        source[0] = 10;
        particle.lifeTime = 200;
        const clone = particle.clone();
        assert.equal(clone.velocity![0], 10);
        assert.equal(particle.velocity![0], 0);
        assert.equal(clone.timeAlive, 0);
        assert.equal(clone.lifeTime, 200);
        assert.equal(clone.stretchMs, 30);
    });

    it("ages emitted particles once and removes them at expiry", async () => {
        const ecs = new EcsManager();
        const system = new TestParticles();
        await ecs.addSystem(system);
        const prefab = new Entity({
            components: [
                new Transform(),
                new ParticleComponent({
                    ...base,
                    getVelocity: () => new Vec3(),
                }),
                new ThreeObject3DComponent(new Mesh()),
            ],
        });
        const emitter = new ParticleEmitterComponent(prefab, 1, 1, 0, 0);
        const parent = ecs.createEntity({
            components: [new Transform(), emitter],
        });
        const particle = parent.children[0].getComponent(ParticleComponent)!;
        ecs.findSystem(ParticleEmitterSystem)!.loop([[emitter]], [parent]);
        system.tick(125);
        assert.equal(particle.timeAlive, 125);
        system.tick(875);
        assert.lengthOf(parent.children, 0);
    });
});
