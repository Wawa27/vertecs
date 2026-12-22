import { Quat, Vec3 } from "ts-gl-matrix";
import { Color, Material, MathUtils, Mesh, Quaternion, Vector3 } from "three";
import { EcsManager, Entity, System } from "../core";
import ParticleComponent from "./particle.component";
import ParticleEmitterComponent from "./particle-emitter.component";
import { Transform } from "../math";
import { ThreeObject3DComponent } from "../threejs";

export default class ParticleSystem extends System<
    [ParticleComponent, Transform, ThreeObject3DComponent]
> {
    readonly #up = new Vector3(0, 1, 0);

    readonly #axis = new Vector3();

    readonly #rotation = new Quaternion();

    readonly #delta = new Vec3();

    readonly #scale = new Vec3();

    public constructor() {
        super([ParticleComponent, Transform, ThreeObject3DComponent]);
    }

    public onAddedToEcsManager(ecsManager: EcsManager) {
        ecsManager.addSystem(new ParticleEmitterSystem());

        this.dependencies.push(ParticleEmitterSystem);
    }

    protected onLoop(
        components: [ParticleComponent, Transform, ThreeObject3DComponent][],
        entities: Entity[],
        deltaTime: number
    ): void {
        for (let i = components.length - 1; i >= 0; i--) {
            const [particle, transform, object] = components[i];
            particle.timeAlive += deltaTime;
            if (particle.timeAlive >= particle.lifeTime) {
                entities[i].destroy();
            } else {
                const age = particle.timeAlive / particle.lifeTime;
                const size = MathUtils.lerp(
                    particle.startScale,
                    particle.endScale,
                    age
                );
                if (particle.velocity) {
                    this.#move(
                        particle,
                        particle.velocity,
                        transform,
                        size,
                        deltaTime
                    );
                } else {
                    transform.translate(particle.direction);
                    Vec3.set(this.#scale, size, size, size);
                    transform.setWorldScale(this.#scale);
                }

                const { material } = object.object3D as Mesh;
                if (Array.isArray(material)) {
                    for (let j = 0; j < material.length; j++)
                        this.#shade(material[j], particle, age);
                } else if (material) this.#shade(material, particle, age);
            }
        }
    }

    #move(
        p: ParticleComponent,
        v: Vec3,
        transform: Transform,
        size: number,
        ms: number
    ): void {
        // Integrate dv/dt = -drag * v - gravity * Y exactly, including zero drag.
        const dt = ms / 1000;
        const travel = p.drag ? -Math.expm1(-p.drag * dt) / p.drag : dt;
        const fall =
            p.drag * dt < 1e-5
                ? dt * dt * (0.5 - (p.drag * dt) / 6)
                : (dt - travel) / p.drag;
        const decay = 1 - p.drag * travel;
        // The transform tracks the streak centre. Recover the previous tip and
        // subtract the new half-length so stretching never changes its path.
        const previous = Math.min(p.stretchMs, p.timeAlive - ms) / 2000;
        const next = Math.min(p.stretchMs, p.timeAlive) / 2000;
        const distance = travel + previous - next * decay;
        Vec3.set(
            this.#delta,
            v[0] * distance,
            v[1] * distance - p.gravity * (fall - next * travel),
            v[2] * distance
        );
        transform.translate(this.#delta);
        Vec3.scale(v, v, decay);
        v[1] -= p.gravity * travel;
        const speed = this.#axis.fromArray(v).length();
        Vec3.set(transform.scaling, size, size + speed * next, size);
        if (p.alignToVelocity && speed > 0) {
            const q = this.#rotation.setFromUnitVectors(
                this.#up,
                this.#axis.divideScalar(speed)
            );
            Quat.set(transform.rotation, q.x, q.y, q.z, q.w);
        }
        transform.dirty = true;
    }

    #shade(
        material: Material & { color?: Color },
        particle: ParticleComponent,
        age: number
    ): void {
        if (
            particle.startOpacity !== undefined ||
            particle.endOpacity !== undefined
        ) {
            if (!material.transparent) {
                material.transparent = true;
                material.needsUpdate = true;
            }
            material.opacity = MathUtils.clamp(
                MathUtils.lerp(
                    particle.startOpacity ?? 1,
                    particle.endOpacity ?? 1,
                    age
                ),
                0,
                1
            );
        }
        const { colors } = particle;
        if (!material.color || !colors.length) return;
        const at = age * (colors.length - 1);
        const index = Math.floor(at);
        const from = colors[index];
        const to = colors[index + 1] ?? from;
        const t = at - index;
        material.color.setRGB(
            MathUtils.lerp(from.x, to.x, t),
            MathUtils.lerp(from.y, to.y, t),
            MathUtils.lerp(from.z, to.z, t)
        );
    }
}

export class ParticleEmitterSystem extends System<[ParticleEmitterComponent]> {
    public constructor() {
        super([ParticleEmitterComponent]);
    }

    public onEntityEligible(
        entity: Entity,
        components: [ParticleEmitterComponent]
    ) {
        const [particleEmitter] = components;

        for (let i = 0; i < particleEmitter.startParticleCount; i++) {
            const particle = particleEmitter.particlePrefab.clone();

            entity.addChild(particle);
        }
    }

    protected onLoop(
        components: [ParticleEmitterComponent][],
        entities: Entity[],
        deltaTime: number
    ): void {
        for (let i = 0; i < components.length; i++) {
            const [particleEmitter] = components[i];
            particleEmitter.emittedParticleCount -=
                (deltaTime / 1000) * particleEmitter.emissionSpeed;

            const { children } = entities[i];

            // ParticleSystem owns age and expiry, including emitted children.
            if (children.length < particleEmitter.maxParticleCount) {
                if (
                    particleEmitter.emittedParticleCount <
                    particleEmitter.emissionSpeed
                ) {
                    const particle = particleEmitter.particlePrefab.clone();

                    const particleTransform = particle.getComponent(Transform);
                    if (!particleTransform) {
                        console.warn(
                            "Transform particle not found on particle ",
                            particle
                        );
                        return;
                    }

                    particleTransform.translate(
                        new Vec3(
                            Math.random() * particleEmitter.emissionRadius -
                                particleEmitter.emissionRadius / 2,
                            0,
                            Math.random() * particleEmitter.emissionRadius -
                                particleEmitter.emissionRadius / 2
                        )
                    );

                    entities[i].addChild(particle);
                    particleEmitter.emittedParticleCount++;
                }
            }
        }
    }
}
