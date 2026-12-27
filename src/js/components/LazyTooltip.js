import * as React from 'preact/compat';
import Tooltip from '@material-ui/core/Tooltip';

// ── LazyTooltip — a Tooltip that costs nothing until it is pointed at ────
//
// A card of the feed holds four tooltips, and nearly all of them are scrolled
// past without ever opening. Each Tooltip still mounts itself, its Popper and
// the style wrappers of both, and renders twice to learn its own anchor.
//
// This one renders its child and nothing else. The first time the child is
// hovered, focused or touched the real Tooltip is mounted next to it, given
// the child's element as its anchor, and handed the event that started it:
// from then on every event goes to it. Same delays, same touch behaviour, same
// markup; the child is never moved, so a tap on it is not lost.
//
// Takes the props of Tooltip. The child is a plain element without a ref or
// mouse, focus or touch listeners of its own (they would be replaced).

const { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } = React;

// What Tooltip clones as its child: draws nothing, and passes on the listeners
// and attributes it is given to the element that is already there.
const Anchor = React.forwardRef(function Anchor({
    node, handlers, title, 'aria-describedby': describedBy,
    onMouseOver, onMouseLeave, onFocus, onBlur, onTouchStart, onTouchEnd,
}, ref) {
    useImperativeHandle(ref, () => node, [node]);
    handlers.current = { onMouseOver, onMouseLeave, onFocus, onBlur, onTouchStart, onTouchEnd };
    useLayoutEffect(() => {
        // The native title gives way to the tooltip while that is open.
        if (title) node.setAttribute('title', title); else node.removeAttribute('title');
        if (describedBy) node.setAttribute('aria-describedby', describedBy); else node.removeAttribute('aria-describedby');
    }, [node, title, describedBy]);
    return null;
});

export default function LazyTooltip({ children, ...props }) {
    const [node, setNode] = useState(null);  // the child's element, once the tooltip is wanted
    const handlers = useRef(null);           // Tooltip's listeners, once it is there
    const first = useRef(null);              // the event that called for it, until it got it
    const listeners = useRef(null);

    if (!listeners.current) {
        const pass = (name, event) => { if (handlers.current && handlers.current[name]) handlers.current[name](event); };
        const start = (name) => (event) => {
            if (handlers.current && !first.current) { pass(name, event); return; }
            if (!first.current) first.current = [name, event];
            setNode(event.currentTarget);
        };
        const end = (name) => (event) => {
            // Left again before the tooltip was even mounted: nothing to open.
            if (first.current) first.current = null; else pass(name, event);
        };
        listeners.current = {
            onMouseOver: start('onMouseOver'), onMouseLeave: end('onMouseLeave'),
            onFocus: start('onFocus'), onBlur: end('onBlur'),
            onTouchStart: start('onTouchStart'), onTouchEnd: end('onTouchEnd'),
        };
    }

    // An effect, not a layout effect: Tooltip learns its anchor in a render of
    // its own, and has to know it before it is handed an event.
    useEffect(() => {
        if (!node || !first.current) return;
        const [name, event] = first.current;
        first.current = null;
        handlers.current[name](event);
    }, [node]);

    const title = typeof props.title === 'string' && props.title ? props.title : undefined;
    return (
        <>
            {React.cloneElement(children, { ...listeners.current, title })}
            {node && (
                <Tooltip {...props}>
                    <Anchor node={node} handlers={handlers} />
                </Tooltip>
            )}
        </>
    );
}
