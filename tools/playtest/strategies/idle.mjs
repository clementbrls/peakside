// Idle player: the first lift (a t-bar from the village) and one green piste down beside it, then nothing at all.
// The baseline that must NOT thrive (tools/playtest/targets.mjs).
export default {
  name: 'idle',
  description: 'first t-bar + one green piste, then never touches anything again',
  week(ctx) {
    const s = ctx.state;
    if (s.lifts.length === 0) {
      const base = ctx.plan.bases()[0];
      if (base) ctx.build(ctx.plan.liftFromBase(base, 'tbar', { slope: 0.15 }), 'first lift');
    }
    if (s.lifts.length > 0 && s.pistes.length === 0) {
      const L = ctx.plan.lifts()[0];
      ctx.build(ctx.plan.pisteFrom(L, 0, { to: 'own' }), 'first piste');
    }
  },
};
