import { assert } from "chai";
import {
    AnimationClip,
    Object3D,
    QuaternionKeyframeTrack,
    VectorKeyframeTrack,
} from "three";
import { Entity } from "../../src/core";
import ThreeAnimationComponent from "../../src/threejs/three-animation.component";
import ThreeObject3DComponent from "../../src/threejs/three-object3D.component";

describe("ThreeAnimationComponent", () => {
    it("clones prefab playback settings and cuts through an active crossfade", () => {
        const template = new ThreeAnimationComponent();
        template.deserialize({
            className: "ThreeAnimationComponent",
            data: {
                crossfadeSeconds: 0.4,
                syncPhases: true,
                clipSpeeds: { Run: 2 },
                instantTransitions: ["Land"],
            },
        });
        const animation = template.clone() as ThreeAnimationComponent;
        const root = new Object3D();
        root.animations = ["Idle", "Run", "Land"].map(
            (name) => new AnimationClip(name, 2, [])
        );
        const entity = new Entity({ components: [animation] });
        entity.addComponent(new ThreeObject3DComponent(root));
        assert.isTrue(animation.syncPhases);
        assert.isUndefined(template.mixer);
        animation.playAnimation("Idle");
        const idle = animation.currentAnimation![0];
        animation.playAnimation("Run");
        const run = animation.currentAnimation![0];
        animation.mixer!.update(0.1);
        assert.closeTo(run.time, 0.2, 1e-6);
        assert.isAbove(idle.getEffectiveWeight(), 0);
        animation.playAnimation("Land");
        const land = animation.currentAnimation![0];
        animation.mixer!.update(0.1);
        assert.isFalse(idle.isRunning());
        assert.isFalse(run.isRunning());
        assert.equal(land.getEffectiveWeight(), 1);
        assert.closeTo(land.time, 0.1, 1e-6);
    });

    it("crossfades the rendered pose without jumping on entry or reversal", () => {
        const root = new Object3D();
        root.animations = [0, 8].map(
            (x, index) =>
                new AnimationClip(String(index), 1, [
                    new VectorKeyframeTrack(".position", [0], [x, 0, 0]),
                ])
        );
        const entity = new Entity();
        entity.addComponent(new ThreeObject3DComponent(root));
        const animation = new ThreeAnimationComponent();
        entity.addComponent(animation);
        animation.crossfadeSeconds = 0.1;
        const sample = (dt: number, expected: number) => {
            animation.mixer!.update(dt);
            assert.closeTo(root.position.x, expected, 1e-5);
        };
        animation.playAnimation("1");
        sample(0, 8); // No fade from bind pose on the very first action.
        animation.playAnimation("0");
        sample(0, 8);
        sample(0.025, 6);
        animation.playAnimation("1");
        sample(0, 6);
        sample(0.05, 7);
        sample(0.05, 8);
    });

    it("releases the displayed composite pose and resumes a held action on reversal", () => {
        const root = new Object3D();
        root.animations = [0, 10, 20].map(
            (x, i) =>
                new AnimationClip(String(i), 1, [
                    new VectorKeyframeTrack(
                        ".position",
                        [0, 1],
                        [x, 0, 0, x + 4, 0, 0]
                    ),
                ])
        );
        const entity = new Entity();
        entity.addComponent(new ThreeObject3DComponent(root));
        const animation = new ThreeAnimationComponent();
        entity.addComponent(animation);
        animation.crossfadeSeconds = 0.1;
        animation.poseReleases = [{ from: "1", to: "2", seconds: 0.32 }];
        const mixer = animation.mixer!;
        animation.playAnimation("0");
        mixer.update(0.2);
        animation.playAnimation("1");
        mixer.update(0.05);
        const held = root.position.x;
        const interrupted = animation.currentAnimation![0];
        animation.playAnimation("2");
        mixer.update(0.08);
        assert.closeTo(root.position.x, held + (20.32 - held) * 0.15625, 1e-5);
        const shown = root.position.x;
        animation.playAnimation("1");
        mixer.update(0);
        assert.closeTo(root.position.x, shown, 1e-5);
        mixer.update(0.1);
        assert.closeTo(interrupted.time, 0.15, 1e-5);
        assert.closeTo(root.position.x, 10.6, 1e-5);
    });

    it("plays masked layers from existing clips at the requested time", () => {
        const root = new Object3D();
        const pelvis = new Object3D();
        pelvis.name = "Pelvis";
        const spine = new Object3D();
        spine.name = "spine_01";
        root.add(pelvis, spine);
        root.animations = [
            new AnimationClip("Run", 1, [
                new VectorKeyframeTrack(
                    "Pelvis.position",
                    [0, 1],
                    [0, 0, 0, 1, 0, 0]
                ),
                new QuaternionKeyframeTrack(
                    "spine_01.quaternion",
                    [0, 1],
                    [0, 0, 0, 1, 0, 0, 0, 1]
                ),
            ]),
            new AnimationClip("Chop", 1, [
                new VectorKeyframeTrack(
                    "Pelvis.position",
                    [0, 1],
                    [0, 0, 0, 0, 0, 0]
                ),
                new QuaternionKeyframeTrack(
                    "spine_01.quaternion",
                    [0, 1],
                    [0, 0, 0, 1, 0, 0, 1, 0]
                ),
            ]),
        ];

        const entity = new Entity();
        entity.addComponent(new ThreeObject3DComponent(root));
        const animation = new ThreeAnimationComponent();
        entity.addComponent(animation);

        animation.playAnimationLayers(
            [
                {
                    name: "run-lower",
                    animationName: "Run",
                    trackFilter: (trackName) => trackName.startsWith("Pelvis."),
                },
                {
                    name: "chop-upper",
                    animationName: "Chop",
                    trackFilter: (trackName) =>
                        trackName.startsWith("spine_01."),
                },
            ],
            0.25
        );

        const layers = animation.currentAnimation!;
        assert.lengthOf(layers, 2);
        assert.deepEqual(
            layers.map((action) => action.getClip().tracks[0].name),
            ["Pelvis.position", "spine_01.quaternion"]
        );
        assert.deepEqual(
            layers.map((action) => action.time),
            [0.25, 0.25]
        );

        animation.playAnimation("Chop", 0.5);
        assert.lengthOf(animation.currentAnimation!, 1);
        assert.equal(animation.currentAnimation![0].getClip().name, "Chop");
        assert.equal(animation.currentAnimation![0].time, 0.5);
    });
});
