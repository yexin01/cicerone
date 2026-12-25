/** Loaded on demand by `LazyMotion`, so the animation engine stays out of the first chunk. */
export const loadMotionFeatures = () => import('./motionDom.ts').then((module) => module.default);
