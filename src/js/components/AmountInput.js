import * as React from "preact/compat";
import { NumberFormatBase, useNumericFormat } from "react-number-format";
import { numericInputProps } from "../utils/numberFormat";

// The separators of the fields that do not follow the Settings locale.
const PLAIN = Object.freeze({
    thousandSeparator: " ",
    decimalSeparator: ".",
    allowedDecimalSeparators: [",", "."],
});

/**
 * The input of every field that takes an amount. In a TextField:
 *
 *   InputProps={{ inputComponent: AmountInput, inputProps: { currency, locale } }}
 *
 * The amount is grouped the way the Settings locale does it (`locale`; without
 * one, "1 234.5") and followed by its currency. `onChange` gets what an input
 * would give, { target: { name, value } }, with the number as a "." decimal
 * string whatever is displayed.
 *
 * It is react-number-format's NumericFormat, taken apart. That one is two
 * layers, each with a state of its own: useNumericFormat holds the number, and
 * NumberFormatBase what is displayed. The second reports to the first what is
 * typed, and also what it was given, from an effect. Preact runs an effect
 * after the next paint, or as the same component renders again, which is after
 * the first layer did: with a second change before that (two keys at once, a
 * value that another field sets), the late report put the old value back, the
 * next one the new value, and the page froze going from one to the other. So:
 *
 *   · only what is typed is reported, and nothing else can put a value back;
 *   · every new value renders the field once more, which runs those effects
 *     right away: the caret of the next key is worked out from them;
 *   · what is typed stays until the parent answers. The field is drawn once
 *     before that: with the parent's old number, 12 for a typed 12.3, the
 *     caret stayed in front of the ".", and the next digits landed there:
 *     12.345 became 1 245.3.
 *
 * What was typed also stays as it was for as long as the parent has the same
 * number. Most keep a number, for which the "0.0" between 0.05 and 0.03 is 0:
 * the field showed "0", and the 3 that followed made it 3.
 *
 * @param {object} props - besides these, whatever react-number-format takes
 * @param {number|string} props.value - as a string, a "." decimal one
 * @param {string} [props.currency] - shown after the amount
 * @param {string} [props.locale] - resolveLocale()
 * @param {number} [props.decimals=3]
 * @param {number} [props.max] - for a parent that cuts a larger amount down to
 *        this: once there, the field only takes a smaller one, or it would go
 *        on showing digits that the amount does not have
 */
const AmountInput = React.memo(
    React.forwardRef(function AmountInput({ value, onChange, inputRef, currency, locale, decimals = 3, max, name, ...other }, ref) {
        const typed = React.useRef("");
        // From a key until what it did is shown.
        const typing = React.useRef(false);
        const number = Number(value);
        // The parent's number when the key was pressed: until it answers, what was typed stays.
        const before = React.useRef(NaN);
        const pending = typing.current && number === before.current;
        const full = max != null && max - number < 10 ** -decimals;
        const { onValueChange, getCaretBoundary, ...field } = useNumericFormat({
            thousandsGroupStyle: "thousand",
            fixedDecimalScale: false,
            allowNegative: false,
            allowLeadingZeros: true,
            ...(locale ? numericInputProps(locale) : PLAIN),
            ...other,
            value: typed.current && (pending || Number(typed.current) === number) ? typed.current : value,
            valueIsNumericString: true,
            name,
            getInputRef: inputRef || ref,
            decimalScale: decimals,
            suffix: currency ? ` ${currency}` : "",
            isAllowed: ({ floatValue }) => !(full && floatValue >= number),
            onValueChange: ({ value: text }) => {
                // The 0 of an empty field gives way to the first digit.
                typed.current = text.replace(/^0+(?=\d)/, "");
                typing.current = true;
                before.current = number;
                if (onChange) onChange({ target: { name, value: typed.current } });
            },
        });
        const [, render] = React.useReducer((n) => n + 1, 0);
        React.useLayoutEffect(() => {
            render();
            const id = setTimeout(() => { typing.current = false; render(); });
            return () => clearTimeout(id);
        }, [field.value, number]);
        return (
            <NumberFormatBase
                {...field}
                onValueChange={(values, info) => { if (info.source === "event") onValueChange(values, info); }}
                getCaretBoundary={(text) => {
                    // Where the caret may go. A number that was cut down goes on
                    // from its end: the rest of what is typed, a "." above all,
                    // would otherwise land in the middle of it.
                    const places = getCaretBoundary(text);
                    const cut = typing.current && !pending && Number(typed.current) > number;
                    return cut ? places.map((_, i) => i === places.lastIndexOf(true)) : places;
                }}
            />
        );
    })
);

export default AmountInput;
