import * as assert from 'assert';
import { applyGraphWrapperUpdate } from '../gl-graph.state.js';

suite('Graph wrapper subscriber context state', () => {
	test('unrelated updates and repeated base context preserve the selected menu context', () => {
		const base = { graph: { branch: 'main' } };
		const overlay = { graph: { branch: 'main', selection: 'row-a' } };
		const state = { props: { context: base, loading: false }, context: overlay };
		const updated = applyGraphWrapperUpdate(state, { loading: true });
		assert.strictEqual(updated.context, overlay);
		assert.strictEqual(updated.props.context, base);
		assert.strictEqual(updated.props.loading, true);
		assert.strictEqual(state.props.loading, false);
		assert.strictEqual(applyGraphWrapperUpdate(updated, { context: base }).context, overlay);
	});

	test('a new subscriber base resets the local selection context', () => {
		const base = { graph: { branch: 'main' } };
		const overlay = { graph: { branch: 'main', selection: 'row-a' } };
		const state = { props: { context: base }, context: overlay };
		const next = { graph: { branch: 'next' } };
		const updated = applyGraphWrapperUpdate(state, { context: next });
		assert.strictEqual(updated.context, next);
		assert.strictEqual(updated.props.context, next);
		assert.strictEqual(state.context, overlay);
	});

	test('explicitly clearing the base clears selection, unlike an omitted field', () => {
		const base = { graph: { branch: 'main' } };
		const overlay = { graph: { branch: 'main', selection: 'row-a' } };
		const state: { props: { context?: typeof base }; context?: typeof base } = {
			props: { context: base },
			context: overlay,
		};
		assert.strictEqual(applyGraphWrapperUpdate({ ...state, context: state.context }, {}).context, overlay);
		const cleared = applyGraphWrapperUpdate({ ...state, context: state.context }, { context: undefined });
		assert.strictEqual(cleared.context, undefined);
		assert.strictEqual(cleared.props.context, undefined);
	});
});
