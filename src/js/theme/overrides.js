export const overrides = {
    MuiCssBaseline: {
        "@global": {
            "*::selection": {
                background: "#ddd",
                color: "#171717"
            },
            // Link colours, for the links of CONTENT: post and comment bodies,
            // the wiki, the FAQ, the legal texts. The app's own navigation
            // links (utils/link.js — a card title, an author name, a tab…)
            // carry data-nav and are left out: they were spans and buttons
            // with a colour of their own, and must keep looking that way,
            // visited or hovered included. `:where()` does both at no cost in
            // specificity: the three content rules weigh exactly what they
            // did, so nothing they used to lose to now loses to them, and the
            // navigation reset weighs nothing, so any class on the link still
            // decides its colour.
            //
            // The base colour is #ffffff: "a" was #eee here, but a second "a"
            // rule further down (it shared a selector list with the checked
            // checkbox) set #ffffff at the same weight and, coming later,
            // won. It moved up here, so every anchor rule is in one place.
            "@supports selector(:where(a))": {
                "a:where(:not([data-nav]))": {
                    color: "#ffffff"
                },
                "a:visited:where(:not([data-nav]))": {
                    color: "#ddd"
                },
                "a:hover:where(:not([data-nav]))": {
                    color: "#fff"
                },
                ":where(a[data-nav])": {
                    color: "inherit",
                    textDecoration: "none"
                },
                // A plain <button> has a colour of its own, the browser's for
                // the page's colour scheme; a link that stands where one stood
                // (data-nav="button", see below) keeps it rather than
                // inheriting. Weightless too: a class that sets a colour
                // decides, as it did on the button.
                ":where(a[data-nav=\"button\"])": {
                    color: "buttontext",
                },
                // A <button> does not inherit its typography: the browser's
                // own sheet gives it a size, a weight, normal line height and
                // letter spacing, centred text. A button that became a
                // navigation link (a ButtonBase, Button or IconButton handed
                // an href renders an <a>) would inherit all of that from its
                // parent instead, and a label with no class of its own would
                // shift by a fraction of a pixel per letter. Here are the same
                // values, weighing nothing like the browser's, so MUI's and
                // the app's classes win exactly as they did. List rows and
                // chips are left out: as buttons they were <div>s. The other
                // two selectors are the other shapes a former button takes: a
                // plain <button> of the app's own that became a link says so
                // (data-nav="button"), and a ripple box kept inside a
                // navigation link is drawn as a <span> there (a <button> in a
                // link would take the click from it).
                ":where(a[data-nav].MuiButtonBase-root:not(.MuiListItem-button):not(.MuiChip-root)), :where(a[data-nav=\"button\"]), :where(a[data-nav] span.MuiButtonBase-root)": {
                    fontSize: "13.3333px",
                    fontWeight: 400,
                    fontStyle: "normal",
                    lineHeight: "normal",
                    letterSpacing: "normal",
                    wordSpacing: "normal",
                    textTransform: "none",
                    textIndent: 0,
                    textShadow: "none",
                    textAlign: "center",
                    textRendering: "auto",
                },
            },
            // Browsers without :where() (Chromium < 88, Firefox < 78) keep
            // the rules as they were. Navigation links only lose their
            // underline there, and may take the content colours.
            "@supports not selector(:where(a))": {
                "a": {
                    color: "#ffffff"
                },
                "a:visited": {
                    color: "#ddd"
                },
                "a:hover": {
                    color: "#fff"
                },
                "a[data-nav]": {
                    textDecoration: "none"
                },
            },
            html: {
                textRendering: "optimizespeed",
                fontFamily: `"Red Hat Display", "Geist Mono"`,
                overflow: "hidden",
                height: "100%",
                maxHeight: "100%",
                backgroundColor: "#000",
                // Dark UI end to end: native controls, autofill tints and the
                // browser's field pop-ups render dark instead of as light
                // boxes inside dark fields (also declared in template.html,
                // so it holds from the first paint).
                colorScheme: "dark",
                // Inherited by everything: no translucent blue tap square on
                // Chromium (Android Chrome, Brave, Samsung). MUI buttons keep
                // their ripple as touch feedback.
                WebkitTapHighlightColor: "transparent",
                WebkitTextSizeAdjust: "100%",
                textSizeAdjust: "100%",
            },
            "body.loaded": {
                fontFamily: `"Red Hat Display", "Geist Mono"`,
                fontSize: "auto !important",
                overflow: "hidden",
                backgroundColor: "#000",
                // The 100% chain (html → body → #app) IS the visible layout
                // viewport. The former min(100dvh, 100%) clamp only restated
                // it — and dvh is not the visible height in every engine
                // (Brave leaves its bottom toolbar out).
                height: "100%",
                maxHeight: "100%",
            },
            "div.MuiChip-root": {
                backgroundColor: "#212121"
            },
            ".MuiChip-root, .MuiAccordion-rounded .MuiTypography-body1": {
                fontFamily: `"Industry Book", "Normative Pro" !important`,
            },
            ".monospace, .MuiBadge-badge": {
                fontFamily: `"Geist Mono", "Red Hat Display" !important`,
            },
            ".MuiFormLabel-root, svg, button, svg.recharts-surface, .MuiTab-wrapper, .MuiListSubheader-root, .MuiList-root > .MuiListSubheader-root": {
                fontFamily: `"Industry Book", "Normative Pro" !important`,
            },
            // The `button` of the rule above, for a button that became a
            // navigation link (utils/link.js — a ButtonBase, Button or
            // IconButton handed an href renders an <a>, which `button` no
            // longer matches). `:where()` keeps the selector at the weight of
            // a bare element, the weight `button` has, so it wins and loses
            // against the very same rules. It sits in a rule of its own: in
            // a browser without :where() one unknown selector would void the
            // whole list above. (The probe differs from the one at the top
            // only because an object cannot hold the same key twice.)
            "@supports selector(:where(button))": {
                "a:where([data-nav].MuiButtonBase-root:not(.MuiListItem-button):not(.MuiChip-root))": {
                    fontFamily: `"Industry Book", "Normative Pro" !important`,
                },
                // …for a plain <button> that became a link, and for a ripple
                // box inside a navigation link, a <span> there (see the
                // typography rule at the top).
                "a:where([data-nav=\"button\"])": {
                    fontFamily: `"Industry Book", "Normative Pro" !important`,
                },
                "span:where(.MuiButtonBase-root):where(a[data-nav] *)": {
                    fontFamily: `"Industry Book", "Normative Pro" !important`,
                },
            },
            "div.recharts-wrapper": {
                overflow: "visible !important",
            },
            "div.recharts-wrapper > svg": {
                overflow: "initial !important",
            },
            ".MuiList-padding": {
                paddingTop: 4,
                paddingBottom: 4
            },
            "body > #app": {
                height: "100%",
            },
            "blockquote": {
                color: "#666"
            },
            "div.MuiTooltip-popper > div.MuiTooltip-tooltip": {
                fontFamily: `"Red Hat Display", "Normative Pro" !important`,
                backgroundColor: "#eee",
                color: "#171717"
            },
            ".MuiButtonBase-root.MuiChip-root": {
                borderRadius: "18px !important",
                backgroundColor: "#272727",
                "& .MuiSvgIcon-root": {
                    fill: "#474747"
                },
                "&:hover": {
                    backgroundColor: "#353535",
                    "& .MuiSvgIcon-root": {
                        fill: "#555555"
                    },
                }
            },
            "div.MuiAccordion-rounded.MuiPaper-rounded": {
                borderRadius: "0px"
            },
            ".MuiListItem-button": {
                borderRadius: "21px !important"
            },
            ".MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline": {
                borderColor: "#ffffff80 !important",
                transition: "border-color 300ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            },
            ".MuiOutlinedInput-root .MuiOutlinedInput-notchedOutline": {
                transition: "border-color 200ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            },
            ".MuiOutlinedInput-root, .MuiFilledInput-root": {
                borderRadius: "16px !important"
            },
            ".MuiFilledInput-root.Mui-focused.MuiAutocomplete-inputRoot": {
                borderBottomLeftRadius: "0px !important",
                borderBottomRightRadius: "0px !important"
            },
            "div.MuiFilledInput-root": {
                backgroundColor: "rgba(255, 255, 255, 0.045)"
            },
            "div.MuiAutocomplete-inputRoot.Mui-focused": {
                borderRadius: "24px"
            },
            "div.MuiFilledInput-adornedEnd": {
                borderRadius: "24px"
            },
            "div.MuiAutocomplete-popper .MuiPaper-root": {
                marginTop: -4,
                borderRadius: "24px",
                borderTopLeftRadius: "0px !important",
                borderTopRightRadius: "0px !important"
            },
            ".MuiPickersDay-current": {
                color: "#000 !important",
                backgroundColor: "#fff !important"
            },
            ".MuiPickersYear-yearSelected": {
                color: "#fff !important"
            },
            ".MuiPickersCalendarHeader-iconButton": {
                backgroundColor: "#171717 !important"
            },
            ".MuiPickersToolbar-toolbar": {
                backgroundColor: "#171717 !important"
            },
            "div.MuiDrawer-paperAnchorLeft": {
                borderRadius: "0px 21px 21px 0px"
            },
            "div.MuiFilledInput-underline:before, div.MuiFilledInput-underline:after": {
                width: "calc(100% - 32px)",
                left: "16px"
            },
            ".MuiButtonGroup-groupedTextHorizontal:not(:last-child)": {
                borderRight: "1px solid rgb(255 255 255 / 10%)"
            },
            "h1 > p, h2 > p, h3 > p, h4 > p, h5 > p, h6 > p": {
                margin: 0,
            },
            ".shiny": {
                overflow: "hidden",
            },
            ".shiny::after": {
                position: "absolute",
                width: "100%",
                height: "100%",
                content: `""`,
                backgroundColor: "#00000000",
                background: "linear-gradient(-135deg, transparent 20%, rgba(255,255,255, .1) 20%, rgba(255,255,255, .1) 50%, transparent 50%), linear-gradient(-135deg, transparent 25%, rgba(255,255,255, .1) 25%, rgba(255,255,255, .1) 45%, transparent 45%), linear-gradient(-135deg, transparent 30%, rgba(255,255,255, .15) 30%, rgba(255,255,255, .15) 40%, transparent 40%)",
                backgroundSize: "200%",
                backgroundPosition: "200% 50%",
                transition: "c",
            },
            "span.MuiSlider-root": {
                color: "#eee"
            },
            "span.MuiSlider-valueLabel > span > span": {
                color: "#222"
            },
            // A spinner waiting in a tab that is not on screen (the comments
            // of a post, before their tab is opened) would restyle the page on
            // every frame: its dash animation cannot run on the compositor.
            ".react-swipeable-view-container > [aria-hidden=\"true\"] .MuiCircularProgress-root, .react-swipeable-view-container > [aria-hidden=\"true\"] .MuiCircularProgress-circle": {
                animationPlayState: "paused",
            },
            ".shiny::after:hover": {
                backgroundPosition: "0% 50%",
                transition: "background-position cubic-bezier(0.4, 0, 0.2, 1) 175ms",
            },
            ".pixelated, .pixelated *, .pixelated:not(a), .pixelated:not(a) *": {
                imageRendering: "-moz-crisp-edges",
            },
            ".pixelated, .pixelated *, .pixelated:not(b), .pixelated:not(b) *": {
                imageRendering: "-webkit-crisp-edges",
            },
            ".pixelated, .pixelated *, .pixelated:not(c), .pixelated:not(c) *": {
                imageRendering: "-o-pixelated",
            },
            ".pixelated, .pixelated *, .pixelated:not(d), .pixelated:not(d) *": {
                imageRendering: "-o-crisp-edges",
            },
            ".pixelated, .pixelated *, .pixelated:not(e), .pixelated:not(e) *": {
                imageRendering: "crisp-edges",
            },
            ".pixelated, .pixelated *, .pixelated:not(f), .pixelated:not(f) *": {
                "-ms-interpolation-mode": "nearest-neighbor",
            },
            ".pixelated, .pixelated *, .pixelated:not(g), .pixelated:not(g) *": {
                imageRendering: "pixelated",
            },
            "video": {
                animationName: "$fadin",
                animationDuration: "550ms",
                animationFillMode: "both",
                animationDelay: "50ms",
                "@global": {
                    // opacity, not filter: opacity() — same fade, run by the
                    // compositor, and with fill-mode both the old final
                    // `filter: opacity(1)` stayed on every video for good (a
                    // filter layer each, re-filtered on every frame played).
                    "@keyframes fadin": {
                        "0%": {opacity: 0, animationTimingFunction: "linear"},
                        "20%": {opacity: 0, animationTimingFunction: "cubic-bezier(0.280, 0.840, 0.420, 1)"},
                        "100%": {opacity: 1, animationTimingFunction: "cubic-bezier(0.280, 0.840, 0.420, 1)"},
                    }
                },
            },
            ".fade-in-500-500": {
                verticalAlign: "inherit",
                animationName: "$fadin500500",
                animationDuration: "500ms",
                animationTimingFunction: "cubic-bezier(0.280, 0.840, 0.420, 1)",
                animationFillMode: "both",
                animationDelay: "500ms",
                "@global": {
                    "@keyframes fadin500500": {
                        "0%": {opacity: 0},
                        "100%": {opacity: 1},
                    }
                }
            },
            ".emoji": {
                verticalAlign: "inherit",
                height: "1em",
                width: "1em",
            },
            ".bouncehover:hover": {
                animation: "$bounce 1.2s cubic-bezier(0.280, 0.840, 0.420, 1) infinite 1s",
                "@global": {
                    "@keyframes bounce": {
                        "0%": {transform: "scale(1,1) translateY(0)"},
                        "10%": {transform: "scale(1.1,.9) translateY(0)"},
                        "30%": {transform: "scale(.9,1.1) translateY(-40px)"},
                        "50%": {transform: "scale(1.05,.95) translateY(0)"},
                        "57%": {transform: "scale(1,1) translateY(-3px)"},
                        "64%": {transform: "scale(1,1) translateY(0)"},
                        "100%": {transform: "scale(1,1) translateY(0)"},
                    }
                }
            },
            ".pulse": {
                animation: "$pulse 1.8s cubic-bezier(0.280, 0.840, 0.420, 1) infinite 0s",
                "@global": {
                    "@keyframes pulse": {
                        "0%": {transform: "scale(.9)"},
                        "10%": {transform: "scale(1)"},
                        "30%": {transform: "scale(.925)"},
                        "50%": {transform: "scale(1)"},
                        "57%": {transform: "scale(.9)"},
                        "64%": {transform: "scale(1)"},
                        "100%": {transform: "scale(.95)"},
                    }
                }
            },
            ".emoji-100": {
                verticalAlign: "inherit",
                height: "1em",
                width: "1.5em",
                transform: "scale(1.5)",
            },
            ".emoji-150": {
                verticalAlign: "inherit",
                height: "1.5em",
                width: "3em",
                transform: "scale(1.5)",
            },
            ".highlighted": {
                backgroundColor: "#e8ecfe",
            },
            "p img": {
                width: "100%",
                borderRadius: "32px"
            },
            'p img[alt~="emoji"]': {
                width: "1em",
                verticalAlign: "middle",
            },
            "*::-webkit-scrollbar": {
                width: "4px",
                padding: "2px"
            },
            "*::-webkit-scrollbar-track": {
                backgroundColor: "transparent"
            },
            "*::-webkit-scrollbar-thumb": {
                backgroundColor: "rgba(124,124,124,.3)",
                zIndex: "1",
                borderRadius: "2px"
            },
            ".MuiTouchRipple-rippleVisible": {
                contain: "layout size style",
                animation: "MuiTouchRipple-keyframes-enter 300ms cubic-bezier(0.4, 0, 0.2, 1)"
            },
            ".MuiAvatar-root": {
                contain: "style layout",
            },
            ".MuiTableSortLabel-root.MuiTableSortLabel-root.MuiTableSortLabel-active": {
                color: "inherit"
            },
            "div.MuiAccordion-root div.MuiAccordionDetails-root": {
                display: "block"
            },
            "div.MuiAccordionSummary-root > div.MuiAccordionSummary-content > *": {
                fontFamily: '"Industry Book", "Normative Pro"',
                fontWeight: "bold",
                width: "100%"
            },
            "div.MuiAccordion-root:before": {
                display: 'none !important',
            },
            "div.MuiAccordion-root.Mui-expanded + div.MuiAccordion-root:before": {
                display: 'none !important',
            },
            "div.MuiAccordion-root.Mui-expanded:before": {
                display: 'none !important',
            },
            "button.MuiButtonGroup-groupedHorizontal:not(:last-child)":{borderTopRightRadius: "0px !important", borderBottomRightRadius: "0px !important"},
            "button.MuiButtonGroup-groupedHorizontal:not(:first-child)":{borderTopLeftRadius: "0px !important", borderBottomLeftRadius: "0px !important"},
            // The same two for a grouped Button that is a navigation link (the
            // follower / following counts), at the same weight: see the font
            // rule above.
            "@supports selector(:where(span))": {
                "a.MuiButtonGroup-groupedHorizontal:where([data-nav]):not(:last-child)":{borderTopRightRadius: "0px !important", borderBottomRightRadius: "0px !important"},
                "a.MuiButtonGroup-groupedHorizontal:where([data-nav]):not(:first-child)":{borderTopLeftRadius: "0px !important", borderBottomLeftRadius: "0px !important"},
            },
            "div.MuiAccordion-rounded:first-child": { borderTopLeftRadius: "21px", borderTopRightRadius: "21px" },
            "div.MuiAccordion-rounded:last-child": { borderBottomLeftRadius: "21px", borderBottomRightRadius: "21px" },
            "div.MuiPaper-rounded": {
                borderRadius: "21px"
            },
            ".MuiStepIcon-text": {
                fill: "#000 !important",
                color: "#000 !important",
            },
            ".MuiStepIcon-root.MuiStepIcon-active, .MuiStepIcon-root.MuiStepIcon-completed": {
                color: "#fff !important",
                fill: "#fff !important"
            },
            "div.MuiDialogActions-root": {
                backgroundColor: "transparent",
                padding: "24px",
                "& .MuiButton-root": {
                    color: "#666",
                    borderRadius: "12px"
                },
                "& .MuiButton-containedPrimary": {
                    color: "#aaa",
                    backgroundColor: "#222",
                    boxShadow: "0px 3px 1px -2px rgba(34, 34, 34,0.2),0px 2px 2px 0px rgba(34, 34, 34,0.14),0px 1px 5px 0px rgba(34, 34, 34,0.12)"
                },
                "& .MuiButton-containedPrimary.Mui-disabled": {
                    color: "#666",
                    backgroundColor: "#222",
                    boxShadow: "none"
                },
                "& .MuiButton-containedPrimary:hover": {
                    color: "#ddd",
                    backgroundColor: "#333"
                }
            },
            "div.MuiAutocomplete-inputRoot.Mui-focused:before, div.MuiAutocomplete-inputRoot.Mui-focused:after": {
                left: 0,
                width: "calc(100%)",
                opacity: .1
            },
            "div.MuiInputBase-root": {
                color: "#ddd",
            },
            "div.MuiFilledInput-root:hover": {
                backgroundColor: "rgba(255, 255, 255, 0.06)"
            },
            "div.MuiFilledInput-underline:before": {
                borderBottom: "1px solid #ffffff40"
            },
            "div.MuiFilledInput-underline:hover:before": {
                borderBottom: "1px solid #ffffffa8"
            },
            "div.MuiAlert-standardInfo": {
                color: "#eee",
                backgroundColor: "#101010",
                borderRadius: "21px"
            },
            "div.MuiAlert-standardInfo div.MuiAlert-icon": {
                color: "#fff"
            },
            "div.MuiAlert-message": {
                color: "#bbb"
            },
            "div.MuiFilledInput-underline:after, div.MuiFilledInput-underline:after": {
                borderBottom: "2px solid #eee"
            },
            ".MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline": {
                borderColor: "#666"
            },
            "span > span.MuiSwitch-colorPrimary + .MuiSwitch-track": {
                opacity: 0.15
            },
            "span > span.MuiSwitch-colorPrimary.Mui-checked + .MuiSwitch-track": {
                opacity: 0.45,
                backgroundColor: "#fff"
            },
            "span > span.MuiSwitch-colorPrimary.Mui-checked": {
                color: "#efefef"
            },
            "span > span.MuiSwitch-colorPrimary": {
                color: "#c6c6c6"
            },
            ".MuiRadio-colorPrimary.Mui-checked, .MuiCheckbox-colorPrimary.Mui-checked, .MuiRadio-colorSecondary.Mui-checked": {
                color: "#ffffff !important"
            },
            ".MuiFormLabel-root.Mui-focused": {
                color: "#fff !important",
            },
            "div.MuiPaper-root": {
                backgroundColor: "#000000",
                color: "#eee",
            },
            // ── Text fields: no light boxes on focus / autofill ──────────
            // Chromium and WebKit paint an autofilled or previewed field with
            // their own background and text colour from a UA rule marked
            // !important — no author rule can override it. What CAN be done
            // is to stall the change: with a transition this long the field
            // keeps its own (transparent) background and its own text colour
            // for good. (The old rule boxed outlined fields in solid black
            // and left filled / standard fields to the UA's light tint; the
            // `-internal-autofill-selected` selector it shipped with is
            // UA-only and was dropped by every browser.) Firefox tints with a
            // filter instead, which an author rule can reset.
            "input:-webkit-autofill, input:-webkit-autofill:hover, input:-webkit-autofill:focus, input:-webkit-autofill:active, textarea:-webkit-autofill, textarea:-webkit-autofill:hover, textarea:-webkit-autofill:focus, select:-webkit-autofill, select:-webkit-autofill:focus": {
                transition: "background-color 600000s 0s, color 600000s 0s",
                caretColor: "currentColor",
            },
            "input:autofill, textarea:autofill, select:autofill": {
                filter: "none",
            },
            // Selection inside a field: a translucent grey that reads on the
            // dark fields AND on the white dialogs' fields, over the field's
            // own text colour — instead of the page-wide near-white block with
            // dark text, which turned a field into a white square whenever
            // its text got selected on focus (share links, long-press).
            // currentColor, not inherit: with highlight inheritance (Chrome
            // 134+) `inherit` reads the PARENT's ::selection — the page-wide
            // #171717 — while currentColor is the field's own text colour.
            "input::selection, textarea::selection, .MuiInputBase-input::selection": {
                background: "rgba(140, 140, 140, 0.45)",
                color: "currentColor",
            },
            ".MuiCheckbox-colorSecondary.Mui-checked": {
                color: "#fff !important"
            },
            "div.MuiDialog-paper.medium": {
                margin: "0 !important",
                minWidth: "min(100%, 736px)",
                backgroundColor: "#101010"
            },
            "div.MuiMenu-paper": {
                backgroundColor: "#101010"
            },
            ".MuiFab-root.MuiFab-extended": {
                borderRadius: 4,
                background: "#c7c7c7",
                color: "#1a1a1a",
                transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"
            },
            ".MuiFab-root.MuiFab-extended:hover": {
                background: "#ffffff",
                color: "#000",
                transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms"
            },
            ".MuiButtonBase-root.MuiFab-root": {
                borderRadius: 24,
                background: "#c7c7c7",
                color: "#1a1a1a",
                transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"
            },
            ".MuiButtonBase-root.MuiFab-root:hover": {
                background: "#ffffff",
                color: "#000",
                transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms"
            },
            ".MuiSvgIcon-root.MuiChip-deleteIcon": {
                color: "#8484844d",
                transition: "color 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms"
            },
            ".MuiSvgIcon-root.MuiChip-deleteIcon:hover": {
                color: "#848484ba",
                transition: "color 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"
            },
            ".MuiTooltip-popper .MuiTooltip-tooltip": {
                backgroundColor: "#000000",
                fontsize: "16px",
            },".MuiTooltip-popper .MuiTooltip-arrow": {
                color: "#000000",
            },
            ".MuiTooltip-popper.green .MuiTooltip-tooltip": {
                backgroundColor: '#98ff7c88',
                color: '#98ff7c',
            },
            ".MuiDialog-paper h1": {
                color: '#fff',
                margin: "0px 0px 16px 0px"
            },
            "svg": {
                fontFamily: "Open Sans !important"
            },
            "div.MuiPaper-rounded.MuiDialog-paper": {
                borderRadius: "38px"
            },
            "button.MuiButton-root": {
                borderRadius: "12px"
            },
            "button.MuiButton-textPrimary": {
                color: "#ffffff"
            },
            // The same two for a Button that is a navigation link, at the same
            // weight: see the font rule near the top.
            "@supports selector(:where(div))": {
                "a.MuiButton-root:where([data-nav])": {
                    borderRadius: "12px"
                },
                "a.MuiButton-textPrimary:where([data-nav])": {
                    color: "#ffffff"
                },
            },
            "span.MuiBadge-colorPrimary": {
                color: "#aaa",
                backgroundColor: "#333"
            },
            ".MuiDrawer-paper": {
                backgroundColor: "#171717 !important",
                maxWidth: "284px !important"
            },
            ".MuiBadge-colorSecondary": {
                backgroundColor: "#ffffff"
            },
            "div.MuiLinearProgress-barColorPrimary": {
                backgroundColor: "#fff"
            },
            "div.MuiLinearProgress-colorPrimary": {
                backgroundColor: "#4b4b4b"
            },
            // (This rule also named "a": see the link colours at the top.)
            ".MuiCheckbox-colorSecondary.Mui-checked": {
                color: "#ffffff"
            },
            ".MuiCircularProgress-colorPrimary": {
                color: "#ffffff"
            },
            "div.MuiPaper-root.MuiStepper-horizontal": {
                backgroundColor: "transparent !important"
            },
            ".MuiTab-textColorPrimary .MuiTab-wrapper": {
                color: "#ffffff80",
                transition: "color 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"
            },
            ".Mui-selected.MuiTab-textColorPrimary .MuiTab-wrapper": {
                color: "#ffffffCC",
                transition: "color 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms"
            },
            // MUI fades every backdrop in and out itself (an opacity
            // transition). The former `filter: opacity(1)` here kept a filter
            // layer on every backdrop for its whole life, and the extra
            // animation's keyframes were invalid (`transform: opacity(…)` is
            // not a transform), so it composited nothing but cost a layer.
            ".MuiBackdrop-root": {
                backgroundColor: "#1010105c",
            },
            ".MuiFormGroup-row": {
                flexWrap: "wrap",
                alignContent: "stretch",
                justifyContent: "space-between",
            }
        },
    },

    // ── Text-field focus states ──────────────────────────────────────────
    // Merged by MUI into the components' own sheets (same rule, same
    // specificity), so they win without !important.

    // A focused select painted a 5% white rectangle with square corners
    // (borderRadius: 0) inside the rounded field — the "white square" on every
    // select once an option was picked, since the field keeps focus.
    MuiSelect: {
        select: {
            "&:focus": { backgroundColor: "transparent", borderRadius: "inherit" },
        },
    },
    MuiNativeSelect: {
        select: {
            "&:focus": { backgroundColor: "transparent", borderRadius: "inherit" },
        },
    },
    // Filled fields rest at 4.5% white (global rule above) and hover at 6%,
    // but MUI's focused state jumped to 9% — a lighter block appearing the
    // moment the field was focused — and disabled ones to 12%. Focus is shown
    // by the underline; the fill stays at the hover level.
    MuiFilledInput: {
        root: {
            "&$focused": { backgroundColor: "rgba(255, 255, 255, 0.06)" },
            "&$disabled": { backgroundColor: "rgba(255, 255, 255, 0.03)" },
        },
        // See MuiOutlinedInput below.
        input: {
            "&:-webkit-autofill": {
                WebkitBoxShadow: "none",
                WebkitTextFillColor: "currentColor",
                caretColor: "auto",
            },
        },
    },
    // In the dark palette MUI covers an autofilled outlined / filled field
    // with a solid blue box (inset box-shadow #266798) and forces white text
    // and caret — a blue rectangle in a dark form, invisible text in the white
    // dialogs. The global autofill rule above already keeps the field's own
    // background and text colour, so the cover is simply removed.
    MuiOutlinedInput: {
        input: {
            "&:-webkit-autofill": {
                WebkitBoxShadow: "none",
                WebkitTextFillColor: "currentColor",
                caretColor: "auto",
            },
        },
    },
}