import { AnimationAction, AnimationClip, AnimationMixer } from "three";
import { Component, Entity } from "../core";
import type { SerializedComponent } from "../io";
import ThreeObject3DComponent from "./three-object3D.component";
import TransitionMixer from "./TransitionMixer";

type PlaybackSettings = Partial<
    Pick<
        ThreeAnimationComponent,
        | "crossfadeSeconds"
        | "poseReleases"
        | "clipSpeeds"
        | "instantTransitions"
        | "syncPhases"
    >
>;

export default class ThreeAnimationComponent extends Component {
    #mixer?: TransitionMixer;

    /** When positive, crossfade in both directions instead of only fading out. */
    public crossfadeSeconds = 0;

    /** On these edges, ease from the displayed pose instead of advancing it. */
    public poseReleases: readonly {
        from: string;
        to: string;
        seconds: number;
    }[] = [];

    public clipSpeeds: Readonly<Record<string, number>> = {};

    public instantTransitions: readonly string[] = [];

    /** Let the animation driver align playback to externally timed phases. */
    public syncPhases = false;

    public applySettings(settings: PlaybackSettings): void {
        this.crossfadeSeconds =
            settings.crossfadeSeconds ?? this.crossfadeSeconds;
        this.poseReleases = settings.poseReleases ?? this.poseReleases;
        this.clipSpeeds = settings.clipSpeeds ?? this.clipSpeeds;
        this.instantTransitions =
            settings.instantTransitions ?? this.instantTransitions;
        this.syncPhases = settings.syncPhases ?? this.syncPhases;
    }

    public deserialize({ data }: SerializedComponent<PlaybackSettings>): void {
        if (data) this.applySettings(data);
    }

    #clips?: AnimationClip[];

    #actions?: Map<string, AnimationAction[]>;

    #currentAnimations?: AnimationAction[];

    #layerActions: Map<string, AnimationAction[]>;

    public constructor() {
        super();

        this.#actions = new Map();
        this.#layerActions = new Map();
    }

    public onAddedToEntity(entity: Entity) {
        const component = entity.getComponent(ThreeObject3DComponent);
        if (!component) {
            return;
        }
        this.createMixer(component);
    }

    public onComponentAddedToAttachedEntity(component: Component) {
        if (component instanceof ThreeObject3DComponent) {
            this.createMixer(component);
        }
    }

    private createMixer(meshComponent: ThreeObject3DComponent) {
        const { object3D } = meshComponent;
        const firstChild = object3D.children[0];
        const animatedRoot =
            object3D.children.length === 1 &&
            firstChild &&
            "animations" in firstChild &&
            Array.isArray(firstChild.animations)
                ? firstChild
                : object3D;

        this.#mixer = new TransitionMixer(animatedRoot);
        this.#clips = animatedRoot.animations;
        this.#clips.forEach((clip) => {
            const action = this.#mixer?.clipAction(clip);
            if (action) {
                // Models with multiple armatures can expose several clips that
                // share the same name. Keep every action so all of them play.
                const actions = this.#actions!.get(clip.name) ?? [];
                actions.push(action);
                this.#actions!.set(clip.name, actions);
                action.weight = 0;
                action.play();
            } else {
                console.warn("No action found for clip ", clip);
            }
        });
    }

    public playAnimation(animationName?: string, startAt = 0) {
        // TODO: Move this to the system
        if (!this.#clips || !animationName) {
            console.warn("No clips found or animation name not provided");
            return;
        }

        if (
            this.#currentAnimations &&
            this.#currentAnimations.length > 0 &&
            this.#currentAnimations.every(
                (action) => action.getClip().name === animationName
            )
        ) {
            return;
        }

        const actions = this.#actions?.get(animationName);

        if (!actions || actions.length === 0) {
            console.warn("No action found");
            return;
        }

        if (this.instantTransitions.includes(animationName)) {
            this.#mixer!.stopTransition();
            this.#mixer!.stopAllAction();
            this.#currentAnimations = undefined;
        }
        this.#playActions(actions, startAt, 0.2);
        const speed = this.clipSpeeds[animationName] ?? 1;
        actions.forEach((action) => action.setEffectiveTimeScale(speed));
    }

    public playAnimationLayers(
        layers: {
            name: string;
            animationName: string;
            trackFilter: (trackName: string) => boolean;
        }[],
        startAt = 0
    ): void {
        if (!this.#clips || !this.#mixer) {
            console.warn("No clips found");
            return;
        }
        const clips = this.#clips;
        const mixer = this.#mixer;

        const actions = layers.flatMap((layer) => {
            const cached = this.#layerActions.get(layer.name);
            if (cached) {
                return cached;
            }

            const layerActions = clips
                .filter((clip) => clip.name === layer.animationName)
                .map((clip, index) => {
                    const maskedClip = clip.clone();
                    maskedClip.name = `${layer.animationName}::${layer.name}:${index}`;
                    maskedClip.tracks = maskedClip.tracks.filter((track) =>
                        layer.trackFilter(track.name)
                    );
                    const action = mixer.clipAction(maskedClip);
                    action.weight = 0;
                    action.play();
                    return action;
                });
            this.#layerActions.set(layer.name, layerActions);
            return layerActions;
        });

        if (
            actions.length === 0 ||
            (this.#currentAnimations?.length === actions.length &&
                actions.every((action) =>
                    this.#currentAnimations?.includes(action)
                ))
        ) {
            return;
        }

        this.#playActions(actions, startAt, 0.1);
    }

    #playActions(
        actions: AnimationAction[],
        startAt: number,
        outgoingFade: number
    ): void {
        const previous = this.#currentAnimations ?? [];
        this.#currentAnimations = actions;
        const release = this.poseReleases.find(
            (edge) =>
                edge.from === previous[0]?.getClip().name &&
                edge.to === actions[0]?.getClip().name
        );
        const duration = release?.seconds ?? this.crossfadeSeconds;
        if (previous.length && duration > 0) {
            this.#mixer!.transitionTo(
                previous,
                actions,
                startAt,
                duration,
                !!release
            );
            return;
        }
        actions.forEach((action) => {
            action.reset();
            action.time = startAt;
            action.setEffectiveTimeScale(1);
            action.setEffectiveWeight(1);
            action.play();
        });
        previous.forEach((action) => action.fadeOut(outgoingFade));
    }

    public stopAnimation() {
        this.#mixer?.stopTransition();
        this.#currentAnimations?.forEach((action) => action.stop());
        this.#currentAnimations = undefined;
    }

    public get currentAnimation(): AnimationAction[] | undefined {
        return this.#currentAnimations;
    }

    public get mixer(): AnimationMixer | undefined {
        return this.#mixer;
    }

    public get clips(): AnimationClip[] | undefined {
        return this.#clips;
    }

    public clone(): Component {
        const copy = new ThreeAnimationComponent();
        copy.applySettings(this);
        return copy;
    }
}
