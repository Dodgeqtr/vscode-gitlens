/** Maintain local selection context while its subscriber-provided base remains unchanged. */
export type GraphWrapperState<P extends { context?: unknown }> = {
	props: P;
	context: P['context'];
};

export function applyGraphWrapperUpdate<P extends { context?: unknown }>(
	state: GraphWrapperState<P>,
	update: Partial<P>,
): GraphWrapperState<P> {
	const props = { ...state.props, ...update };
	return {
		props: props,
		context: Object.is(props.context, state.props.context) ? state.context : props.context,
	};
}
