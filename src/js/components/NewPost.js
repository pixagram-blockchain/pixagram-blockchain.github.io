import * as React from "preact/compat";
import { useState, useCallback, useMemo, useEffect, useRef, memo, useReducer, useLayoutEffect } from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import RadioGroup from "@material-ui/core/RadioGroup";
import DialogActions from "@material-ui/core/DialogActions";
import DialogContent from "@material-ui/core/DialogContent";
import DialogContentText from "@material-ui/core/DialogContentText";
import Button from "@material-ui/core/Button";
import Dialog from "@material-ui/core/Dialog";
import Typography from "@material-ui/core/Typography";
import Input from "@material-ui/core/Input";
import Box from "@material-ui/core/Box";
import CircularProgress from "@material-ui/core/CircularProgress";
import FormControl from "@material-ui/core/FormControl";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import FormHelperText from "@material-ui/core/FormHelperText";
import FormLabel from "@material-ui/core/FormLabel";
import Radio from "@material-ui/core/Radio";
import TextField from "@material-ui/core/TextField";
import Slider from "@material-ui/core/Slider";
import Switch from "@material-ui/core/Switch";
import Checkbox from "@material-ui/core/Checkbox";
import InputAdornment from "@material-ui/core/InputAdornment";
import * as actions from "../actions/utils";
import dispatcher from "../dispatcher";
import { ToxicityWatcher } from "./ToxicityHint";
import InsertDriveFileIcon from "@material-ui/icons/InsertDriveFileOutlined";
import CompareIcon from "@material-ui/icons/Compare";
import SendIcon from "@material-ui/icons/Send";
import ImageIcon from "@material-ui/icons/Image";
import DescriptionIcon from "@material-ui/icons/Description";
import CloseIcon from "@material-ui/icons/Close";
import EditIcon from "@material-ui/icons/Edit";
import ErrorIcon from "@material-ui/icons/Error";
import {isArtworkPixelart, normalizeUpload, processImageFile, quantizeImageData, AI_SLIDER_MIN, AI_SLIDER_MAX, AI_SLIDER_DEFAULT} from "../utils/pix2art/file2imgd";
import JSLoader from "../utils/JSLoader";
import Fade from "@material-ui/core/Fade";
import LicenseCustomizationDialog from "./LicenseCustomizationDialog";
import ImageEditor from "./ImageEditor";
import PixelEditorDialog, { preloadPixelEditor } from "./pixel-editor";
import { PIXA_LICENSE_BASE } from "../utils/pixa_license";
import { resolveDefaultLicense } from "../utils/default_license";
import { AI_TYPE, NO_AI, fileDeclaresAi, prefillAiUsed } from "../utils/ai_provenance";
import { loadNsfwDetect, nsfwImageKey } from "../utils/nsfw_suggest";
import { get_cached_settings as getCachedSettings, subscribe as subscribeSettings, same_setting_value as sameSettingValue } from "../utils/settings";
import Chip from "@material-ui/core/Chip";
import GavelIcon from "@material-ui/icons/Gavel";
import CheckCircleIcon from "@material-ui/icons/CheckCircle";
import Paper from "@material-ui/core/Paper";
import IconButton from "@material-ui/core/IconButton";
import ButtonGroup from "@material-ui/core/ButtonGroup";
import Grid from "@material-ui/core/Grid";
import InfoOutlinedIcon from "@material-ui/icons/InfoOutlined";
import Tab from "@material-ui/core/Tab";
import Tabs from "@material-ui/core/Tabs";
import AddPhotoAlternateIcon from "@material-ui/icons/AddPhotoAlternate";
import Portal from "@material-ui/core/Portal";
import Autocomplete from "@material-ui/lab/Autocomplete";

import { t, errorText, tk, tx, useLanguage, getLocaleCode } from "../utils/text";
import { isMaturePrompt, isMatureTag } from "../utils/store";
import { STORE_GATE, SCREEN, screenPicture, notifyStoreGate, warmupStoreGate } from "../utils/storeGate";

// A weight shown to the user, with the app locale's decimal separator.
const formatKb = (kb) => Number(kb).toLocaleString(getLocaleCode(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

// ============================================================================
// NSFW AUTO-DETECTION (final step)
// ============================================================================
// Bridges to the same on-device classifier PaperCard uses to blur feed
// images (utils/nsfw.js). Here it runs once on the final "Post" step over
// the image being published and auto-enables the NSFW switch when the
// content is detected as mature/sensitive.
//
// The detector pulls in a heavy model + onnxruntime that must NOT block the
// NewPost dialog bundle or first paint, so it is dynamic-import()ed lazily and
// cached at module scope by utils/nsfw_suggest.js (loadNsfwDetect), which
// EditPostDialog shares for an edited picture; the verdict cache is keyed by
// nsfwImageKey, a hash of the encoded image. Detection is purely advisory: it
// never blocks publishing and only ever turns the flag ON.

// ============================================================================
// STORE BUILDS: CREATION GATE (Google Play / App Store)
// ============================================================================
// The store versions of the app must not let anyone upload, generate or
// publish mature content (Google Play: Sexual Content and AI-Generated Content
// policies; Apple: guideline 1.1.4). In a store build (utils/store.js) every
// picture that enters this wizard is checked with the on-device classifier the
// feed already uses (utils/nsfw.js, classifyImage), at each point where a new
// picture appears — before it is shown:
//   - a pick, drop, paste, share-sheet or "open with" launch (processFileUpload)
//   - a crop (handleImageEditorComplete)
//   - the pixel-art probe result and every conversion / AI result
//   - and once more on Publish, on the exact pixels being posted.
// The pixel editor checks by itself what it opens on, what is pasted or
// dropped on its canvas and what Done hands back (PixelEditorDialog), so its
// result arrives here already checked.
// A picture classified as mature is erased and a snackbar says why. A picture
// that can't be checked (the model failed to load…) is not used either: in a
// store build nothing unchecked is shown or published. The "Create image" tab
// also refuses a description that plainly asks for mature content before any
// request leaves the device (isMaturePrompt).
// The check itself (STORE_GATE, SCREEN, screenPicture, notifyStoreGate) lives
// in utils/storeGate.js. In the browser STORE_GATE is false and none of this
// runs: the wizard keeps its advisory NSFW auto-flag on the final step.

// Fallback source of pixels for classification: decode the (bare, WEBP) post
// body to ImageData. Only used when the live `preview` ImageData isn't on hand.
function decodeBase64ToImageData(base64) {
    return new Promise((resolve) => {
        if (!base64) return resolve(null);
        try {
            const img = new Image();
            img.onload = () => {
                try {
                    const c = document.createElement("canvas");
                    c.width = img.naturalWidth;
                    c.height = img.naturalHeight;
                    const ctx = c.getContext("2d");
                    if (!ctx) return resolve(null);
                    ctx.drawImage(img, 0, 0);
                    resolve(ctx.getImageData(0, 0, c.width, c.height));
                } catch (e) { resolve(null); }
            };
            img.onerror = () => resolve(null);
            img.src = "data:image/webp;base64," + base64;
        } catch (e) { resolve(null); }
    });
}

// ============================================================================
// VALIDATION CONSTANTS
// ============================================================================

const VALIDATION = {
    TITLE_MAX_LENGTH: 36,
    DESCRIPTION_MAX_LENGTH: 1024,
    AI_MAX_LENGTH: 128,
    TAGS_MIN_COUNT: 1,
    TAGS_MAX_COUNT: 5,
    TAG_MIN_LENGTH: 3,
    TAG_PATTERN: /^[a-z][a-z0-9\-]*$/,
    TAG_INVALID_CHARS: /[^a-z0-9\-]/g,
    TAG_STARTS_WITH_NUMBER_OR_MINUS: /^[0-9\-]/,
    TAG_CONTAINS_DOT: /\./
};

const RECOMMENDED_TAGS = ["selfies", "gaming", "fantasy", "landscape", "retro", "couples", "technology", "animals", "family", "sport", "holidays", "work", "pets", "abstract", "nude", "friends", "drawing", "vehicules", "events", "hobbies", "art", "myself", "fun", "intro", "travel", "fashion", "nature", "space", "comics"];
// What the tag field suggests: a store build never suggests a mature tag
// (Google Play: "don't promote or recommend sexual content").
const SUGGESTED_TAGS = STORE_GATE ? RECOMMENDED_TAGS.filter((tag) => !isMatureTag(tag)) : RECOMMENDED_TAGS;

// ============================================================================
// VALIDATION FUNCTIONS
// ============================================================================
// Every `error` is a tk() descriptor, not a string: errors are kept in the
// reducer state (validationErrors) and shown later, so they are resolved with
// tx() where they render — a language switch re-translates them, and nothing
// here depends on the language file having loaded.

const validateTitle = (title) => {
    if (!title || !title.trim()) {
        return { valid: false, error: tk("components.new_post.title_is_required") };
    }
    if (title.length > VALIDATION.TITLE_MAX_LENGTH) {
        return { valid: false, error: tk("components.new_post.title_must_be_characters_or_less_currently", {
                TITLE_MAX_LENGTH: VALIDATION.TITLE_MAX_LENGTH,
                title_count: title.length
            }) };
    }
    return { valid: true, error: null };
};

// The description is optional: a blank (or whitespace-only) description is
// valid and is published as an empty string. Only the length ceiling applies.
const validateDescription = (description) => {
    const value = description || "";
    if (value.length > VALIDATION.DESCRIPTION_MAX_LENGTH) {
        return { valid: false, error: tk("components.new_post.description_must_be_characters_or_less_currently", {
                DESCRIPTION_MAX_LENGTH: VALIDATION.DESCRIPTION_MAX_LENGTH,
                description_count: value.length
            }) };
    }
    return { valid: true, error: null };
};

const validateSingleTag = (tag) => {
    if (!tag || tag.length < VALIDATION.TAG_MIN_LENGTH) {
        return { valid: false, error: tk("words.tag_must_be_at_least_tag_min", {
                TAG_MIN_LENGTH: VALIDATION.TAG_MIN_LENGTH
            }) };
    }
    if (VALIDATION.TAG_STARTS_WITH_NUMBER_OR_MINUS.test(tag)) {
        return { valid: false, error: tk("components.new_post.tag_cannot_begin_with_a_number_or_minus_sign") };
    }
    if (VALIDATION.TAG_CONTAINS_DOT.test(tag)) {
        return { valid: false, error: tk("components.new_post.tag_cannot_contain_dots") };
    }
    if (!VALIDATION.TAG_PATTERN.test(tag)) {
        return { valid: false, error: tk("components.new_post.tag_can_only_contain_lowercase_letters_numbers") };
    }
    return { valid: true, error: null };
};

const validateTags = (tags) => {
    if (!tags || tags.length < VALIDATION.TAGS_MIN_COUNT) {
        return { valid: false, error: tk("components.new_post.at_least_tag_is_required", {
                TAGS_MIN_COUNT: VALIDATION.TAGS_MIN_COUNT
            }) };
    }
    if (tags.length > VALIDATION.TAGS_MAX_COUNT) {
        return { valid: false, error: tk("words.maximum_tags_max_count_tags_allowed", {
                TAGS_MAX_COUNT: VALIDATION.TAGS_MAX_COUNT
            }) };
    }

    for (const tag of tags) {
        const tagValidation = validateSingleTag(tag);
        if (!tagValidation.valid) {
            // The nested descriptor is resolved by tx() along with this one.
            return { valid: false, error: tk("components.new_post.tag_error", {
                    tag: tag,
                    error: tagValidation.error
                }) };
        }
    }

    return { valid: true, error: null };
};

// The "AI used" field (json_metadata.ai): free text, and required when the
// app itself ran an AI step. It is pre-filled then, so the requirement only
// bites when the author clears it.
const validateAiUsed = (aiUsed, required) => {
    const value = aiUsed || "";
    if (required && !value.trim()) {
        return { valid: false, error: tk("components.new_post.ai_used_is_required") };
    }
    if (value.length > VALIDATION.AI_MAX_LENGTH) {
        return { valid: false, error: tk("components.new_post.ai_used_must_be_characters_or_less_currently", {
                AI_MAX_LENGTH: VALIDATION.AI_MAX_LENGTH,
                ai_count: value.length
            }) };
    }
    return { valid: true, error: null };
};

const validateAllFields = (title, description, tags, aiUsed, aiRequired) => {
    const errors = {};

    const titleValidation = validateTitle(title);
    if (!titleValidation.valid) {
        errors.title = titleValidation.error;
    }

    const descriptionValidation = validateDescription(description);
    if (!descriptionValidation.valid) {
        errors.description = descriptionValidation.error;
    }

    const tagsValidation = validateTags(tags);
    if (!tagsValidation.valid) {
        errors.tags = tagsValidation.error;
    }

    const aiValidation = validateAiUsed(aiUsed, aiRequired);
    if (!aiValidation.valid) {
        errors.ai = aiValidation.error;
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors
    };
};

// ============================================================================
// PERMLINK GENERATOR
// ============================================================================

const generatePermlink = (title) => {

    const timestamp = Date.now();
    const sanitized = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 24);
    return `${sanitized}-${timestamp}`;
};

const styles = theme => ({
    dialog: {
        "& .MuiDialogContent-root": {
            padding: "24px 24px 0px 24px"
        },
        "& div.MuiPaper-rounded.MuiDialog-paper": {
            width: "min(calc(100% - 64px), 800px)",
            maxWidth: "none",
            '@media (max-width: 864px)': {
                width: "100%",
                maxWidth: "none",
                margin: "none"
            }
        }
    },
    dropZone: {
        width: "100%",
        height: "100%",
        minHeight: "384px",
        maxHeight: "calc(var(--app-h, 100vh) * 0.7)",
        border: "2px dashed #555",
        textAlign: "center",
        verticalAlign: "middle",
        backgroundColor: "transparent",
        transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 225ms",
        position: "relative",
        overflow: "hidden"
    },
    dropZoneActive: {
        width: "100%",
        height: "100%",
        minHeight: "384px",
        border: "2px solid #555",
        textAlign: "center",
        verticalAlign: "middle",
        backgroundColor: "rgba(255, 255, 255, 0.07)",
        transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 25ms",
        position: "relative",
        overflow: "hidden"
    },
    // A picture is resting in the zone (picked, waiting for "Next"): the
    // dashed "drop here" outline gives way to a plain rounded surface — the
    // border stays (transparent) so nothing shifts — and the picture is
    // centred in it.
    dropZoneLoaded: {
        border: "2px solid transparent",
        backgroundColor: "#101010",
        display: "flex",
        alignItems: "center",
        justifyContent: "center"
    },
    whiteDialog: {
        backgroundColor: "#fff !important",
        color: "#000 !important",
        boxShadow: "0px 11px 15px -7px rgb(255 255 255 / 20%), 0px 24px 38px 3px rgb(255 255 255 / 14%), 0px 9px 46px 8px rgb(255 255 255 / 12%) !important",
        "& .MuiButton-textPrimary": {
            color: "#222 !important",
            "&:hover": {
                color: "#000 !important",
            }
        },
        "& .MuiButton-containedPrimary": {
            color: "#fff !important",
            backgroundColor: "#000 !important",
            "&:hover": {
                color: "#ddd !important",
                backgroundColor: "#222 !important",
            }
        },
        "& .MuiRadio-colorPrimary.Mui-checked, & .MuiCheckbox-colorPrimary.Mui-checked, & .MuiRadio-colorSecondary.Mui-checked": {
            color: "#000 !important"
        },
        "& .MuiRadio-root, & .MuiCheckbox-root, & .MuiFormLabel-root.Mui-focused, .MuiTypography-root": {
            color: "#000 !important",
        },
        // Legend of the AI style radio list (theme default is the dark
        // theme's light text.secondary — invisible on this white paper).
        "& .MuiFormLabel-root": {
            color: "rgba(0, 0, 0, 0.6) !important",
        },
        "& .MuiSlider-root": {
            color: "#000 !important",
        },
        "& span.MuiSlider-valueLabel > span > span": {
            color: "#fff !important",
        },
        "& .MuiSlider-markLabelActive": {
            color: "#000"
        },
        "& .MuiSlider-markLabel": {
            color: "rgb(0 0 0 / 70%)"
        }
    },
    // Turbo checkbox under the AI style list: a full-width rounded row of its
    // own. The style fieldset and a bare FormControlLabel are both
    // inline-flex, so without this block the checkbox wraps up beside the
    // radio column whenever it fits (short labels: zh, ko…) and otherwise
    // reads as a fifth style. The whole row toggles the checkbox.
    aiTurbo: {
        display: "flex",
        alignItems: "center",
        margin: "8px 0",
        padding: "2px 16px",
        borderRadius: "21px",
        backgroundColor: "#efefef",
        "& .MuiFormControlLabel-root": {
            flex: 1,
            marginRight: 0
        }
    },
    tagPopper: {
        backgroundColor: "#242424ff !important",
    },
    // The picked picture, shown as-is inside the zone (contained, centred,
    // rounded to sit inside the zone's 21px corners).
    inputImage: {
        margin: "0px",
        borderRadius: "19px",
        display: "block",
        width: "100%",
        maxHeight: "calc(var(--app-h, 100vh) * 0.7)",
        objectFit: "contain",
        userSelect: "none",
        WebkitUserDrag: "none",
        transition: "filter 400ms cubic-bezier(0.4, 0, 0.2, 1) 25ms !important"
    },
    // While the conversion runs the same picture recedes behind the loader:
    // desaturated, dimmed, blurred and slowly pulsing.
    inputImageConverting: {
        filter: "grayscale(1) contrast(.8) brightness(0.55) opacity(0.65) blur(8px)",
        animationName: "$opacity-create",
        animationTimingFunction: "ease-in-out",
        animationDuration: "2400ms",
        animationFillMode: "both",
        animationDelay: "1200ms",
        animationDirection: "alternate",
        animationIterationCount: "infinite",
        "@global": {
            "@keyframes opacity-create": {
                "0%": {opacity: "0.666"},
                "100%": {opacity: "1.000"},
            }
        },
        "&:hover": {
            filter: "grayscale(0.15) contrast(.8) brightness(0.6) opacity(0.7) blur(0px)"
        }
    },
    // Edit / remove buttons pinned to the top-right corner of the picked
    // picture (same dark round buttons as the comparison toggle on Adjust).
    zoneActions: {
        position: "absolute",
        top: 12,
        right: 12,
        zIndex: 11,
        display: "flex",
        gap: 8
    },
    zoneActionButton: {
        padding: "10px",
        backgroundColor: "rgba(0, 0, 0, 0.6)",
        color: "#fff",
        "&:hover": {
            backgroundColor: "rgba(0, 0, 0, 0.78)"
        },
        "&.Mui-disabled": {
            color: "#777",
            backgroundColor: "rgba(0, 0, 0, 0.45)"
        }
    },
    licenseSection: {
        marginBottom: 16
    },
    licensePaper: {
        padding: theme.spacing(2),
        backgroundColor: "#191919",
        borderRadius: "16px",
        border: "1px solid #333"
    },
    licenseHeader: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: theme.spacing(2)
    },
    licenseTitle: {
        display: "flex",
        alignItems: "center",
        gap: theme.spacing(1),
        fontWeight: 600,
        fontSize: "1.1rem"
    },
    licenseSummary: {
        marginTop: theme.spacing(1),
        padding: theme.spacing(1.5),
        backgroundColor: "#0f0f0f",
        borderRadius: "12px",
        fontSize: "0.875rem",
        color: "#bbb"
    },
    licenseStat: {
        display: "flex",
        justifyContent: "space-between",
        marginBottom: theme.spacing(0.5),
        "&:last-child": {
            marginBottom: 0
        }
    },
    licenseStatLabel: {
        color: "#999",
        fontWeight: 500
    },
    licenseStatValue: {
        color: "#fff",
        fontWeight: 400,
    },
    configuredChip: {
        backgroundColor: "#aaa",
        color: "#ffffff",
        fontWeight: 600
    },
    comparisonContainer: {
        position: "relative",
        width: "100%"
    },
    comparisonCanvas: {
        borderRadius: "12px",
        width: "100%",
        transition: "opacity 300ms ease-in-out"
    },
    comparisonButton: {
        position: "absolute",
        top: 16,
        right: 16,
        padding: "6px",
        backgroundColor: "rgba(0, 0, 0, 0.6)",
        color: "#fff",
        "&:hover": {
            backgroundColor: "rgba(0, 0, 0, 0.6)"
        }
    },
    loadingIndicator: {
        position: "absolute",
        top: 12,
        left: 12,
        backgroundColor: "rgba(0, 0, 0, 0.6)",
        color: "#fff",
        padding: "4px 12px",
        borderRadius: "16px",
        fontSize: "0.75rem",
        display: "flex",
        alignItems: "center",
        gap: 4
    },
    cardTabs: {
        backgroundColor: "#171717",
        "& .MuiTab-root": {
            minWidth: "72px !important"
        },
        // Icon + label side by side at the original 48px tab height (MUI's
        // labelIcon default is 72px with the icon stacked on top, which
        // would break the 48px pill indicator). On narrow screens the icons
        // step aside so the labels always fit on one line.
        "& .MuiTab-labelIcon": {
            minHeight: "48px",
            paddingTop: "6px"
        },
        "& .MuiTab-wrapper": {
            flexDirection: "row",
            gap: "8px"
        },
        "& .MuiTab-wrapper > *:first-child": {
            marginBottom: "0px !important"
        },
        '@media (max-width: 704px)': {
            "& .MuiTab-wrapper svg": {
                display: "none"
            }
        },
        "& .MuiTab-textColorPrimary.Mui-selected": {
            backgroundColor: "transparent",
        },
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": {
            color: "#171717 !important",
            zIndex: 1,
        },
        "& .MuiTab-fullWidth": {
            backgroundColor: "transparent",
            color: "#989898",
            transition: "all 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            borderRadius: "21px"
        },
        "& .MuiTab-fullWidth:hover": {
            backgroundColor: "rgba(255,255,255,0.06)"
        },
        "& span.MuiTabs-indicator": {
            height: "48px",
            backgroundColor: "#c7c7c7",
            borderRadius: "21px",
            transform: "scale3d(0.875, 0.75, 1)"
        },
        margin: "0px 0px 24px 0px",
        width: "100%",
        borderRadius: "21px",
        top: 0,
        left: 0,
        zIndex: 1,
        transition: "transform 300ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"
    },
    sendButton: {
        padding: "8px",
        color: "#fff",
        "&:disabled": {
            color: "#555"
        }
    },
    descriptionField: {
        "& .MuiOutlinedInput-root": {
            paddingRight: "4px"
        },
        "& .MuiInputAdornment-root.MuiInputAdornment-positionEnd": {
            marginRight: "16px"
        }
    },
    quantizedMessage: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: theme.spacing(2)
    },
    aspectRatioContainer: {
        marginTop: theme.spacing(2),
        marginBottom: theme.spacing(2)
    },
    aspectRatioColumn: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: theme.spacing(1)
    },
    aspectRatioLabel: {
        fontSize: "0.875rem",
        color: "#999",
        fontWeight: 500,
        marginBottom: theme.spacing(0.5)
    },
    aspectRatioButtonGroup: {
        "& .MuiButton-root": {
            color: "#ccc",
            "&:hover": {
                color: "#fff",
                backgroundColor: "rgba(255,255,255,0.15)"
            }
        },
        "& .MuiButton-contained": {
            color: "#000",
            backgroundColor: "rgba(255,255,255,0.95)",
            "&:hover": {
                color: "#171717 !important",
                backgroundColor: "rgba(255,255,255,0.85) !important"
            }
        }
    },
    sliderContainer: {
        marginTop: theme.spacing(3),
        padding: theme.spacing(2, 2, 4, 2),
        backgroundColor: "#101010",
        borderRadius: "21px 21px 0px 0px"
    },
    sliderLabel: {
        fontSize: "0.875rem",
        color: "#bbb",
        marginBottom: theme.spacing(1),
        fontWeight: 500
    },
    sliderHint: {
        fontSize: "0.75rem",
        color: "#888",
        marginTop: theme.spacing(2)
    },
    // Under a field: a grey hint (tip), or an error (FieldError) in white at
    // the same size, led by a white error icon. Kept apart so restyling one
    // never touches the other.
    hintText: {
        color: "#888",
        fontSize: "0.75rem",
        marginTop: theme.spacing(0.5),
        marginLeft: theme.spacing(1.5)
    },
    errorText: {
        display: "flex",
        alignItems: "flex-start",
        color: "#fff",
        fontSize: "0.75rem",
        marginTop: theme.spacing(0.5),
        marginLeft: theme.spacing(1.5)
    },
    // Takes the text's colour. 16px sits centred in the text's 18px line
    // (0.75rem x 1.5), so the row keeps its height, and stays beside the
    // first line when a long error wraps.
    errorIcon: {
        fontSize: "1rem",
        marginTop: 1,
        marginRight: theme.spacing(0.5)
    },
    // The field itself in error: greyscale outline and label
    errorField: {
        "& .MuiOutlinedInput-root": {
            "& fieldset": {
                borderColor: "#666"
            },
            "&:hover fieldset": {
                borderColor: "#888"
            },
            "&.Mui-focused fieldset": {
                borderColor: "#888"
            }
        },
        "& .MuiFormLabel-root.Mui-error": {
            color: "#888"
        },
        "& .MuiOutlinedInput-root.Mui-error .MuiOutlinedInput-notchedOutline": {
            borderColor: "#666"
        }
    },
    charCounter: {
        color: "#666",
        fontSize: "0.75rem",
        textAlign: "right",
        marginTop: theme.spacing(0.5)
    },
    charCounterWarning: {
        color: "#888"
    },
    charCounterError: {
        color: "#aaa"
    },
    publishConfirmContent: {
        "& .MuiTypography-root": {
            color: "#333 !important"
        }
    },
    publishSummaryItem: {
        display: "flex",
        justifyContent: "space-between",
        padding: theme.spacing(1, 0),
        borderBottom: "1px solid #eee",
        "&:last-child": {
            borderBottom: "none"
        }
    },
    publishSummaryLabel: {
        color: "#666",
        fontWeight: 500
    },
    publishSummaryValue: {
        color: "#333",
        fontWeight: 400,
        maxWidth: "60%",
        textAlign: "right",
        wordBreak: "break-word"
    },
    nsfwSwitch: {
        marginTop: theme.spacing(2),
        marginBottom: theme.spacing(2),
        padding: theme.spacing(1.5),
        borderRadius: "21px",
        border: "1px solid #333"
    },

    // ── AI conversion loader (big spinner + sparkles) ──────────────────────
    // Star "pop" twinkle: born at scale(0)/opacity(0), bounces up past
    // scale(1.1)/opacity(1), then recedes so it can sparkle again. The
    // translate(-50%, -50%) is baked into every keyframe so each star stays
    // centred on its top/left anchor while it scales — a transform set on the
    // element itself would be clobbered by the animation's own transform.
    "@keyframes pixaStarPop": {
        "0%":   { opacity: 0,    transform: "translate(-50%, -50%) scale(0)" },
        "45%":  { opacity: 1,    transform: "translate(-50%, -50%) scale(1.1)" },
        "62%":  { opacity: 1,    transform: "translate(-50%, -50%) scale(0.84)" },
        "78%":  { opacity: 0.9,  transform: "translate(-50%, -50%) scale(1.04)" },
        "100%": { opacity: 0,    transform: "translate(-50%, -50%) scale(0)" }
    },
    // Continuous orbit for the comet layer (a whole square SVG rotated about
    // its own box centre, which coincides with the ring centre).
    "@keyframes pixaSpin": {
        "0%":   { transform: "rotate(0deg)" },
        "100%": { transform: "rotate(360deg)" }
    },
    // Gentle overall breathe so the loader feels alive.
    "@keyframes pixaBreathe": {
        "0%, 100%": { opacity: 0.9 },
        "50%":      { opacity: 1 }
    },
    loaderOverlay: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 12,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
        animation: "$pixaBreathe 3.4s ease-in-out infinite"
    },
    // Square box that the ring + sparkles live in — as tall as the dropzone
    // allows (so the spinner is huge) while staying square and never wider
    // than the box.
    loaderSquare: {
        position: "relative",
        height: "86%",
        aspectRatio: "1 / 1",
        maxWidth: "92%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center"
    },
    // Ring + comet are inset to 82% of the square (9% margin all round) so the
    // sparkles, which sit out near the square's edges, clear the ring instead of
    // overlapping it. Shrink/grow this pair together to keep them aligned.
    loaderRing: {
        position: "absolute",
        top: "9%",
        left: "9%",
        width: "82%",
        height: "82%",
        overflow: "visible",
        filter: "drop-shadow(0 0 12px rgba(255,255,255,0.18))"
    },
    loaderComet: {
        position: "absolute",
        top: "9%",
        left: "9%",
        width: "82%",
        height: "82%",
        overflow: "visible",
        transformOrigin: "50% 50%",
        animation: "$pixaSpin 1.25s linear infinite",
        filter: "drop-shadow(0 0 7px rgba(255,255,255,0.55))",
        willChange: "transform"
    },
    loaderStar: {
        position: "absolute",
        color: "#ffffff",
        pointerEvents: "none",
        transform: "translate(-50%, -50%) scale(0)",
        animationName: "$pixaStarPop",
        animationTimingFunction: "cubic-bezier(0.34, 1.56, 0.64, 1)",
        animationIterationCount: "infinite",
        animationFillMode: "both",
        filter: "drop-shadow(0 0 5px rgba(255,255,255,0.55))",
        willChange: "transform, opacity"
    },
    loaderTextWrap: {
        position: "absolute",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: "66%",
        textAlign: "center",
        pointerEvents: "none",
        userSelect: "none"
    },
    loaderTitle: {
        color: "#ffffff",
        textTransform: "uppercase",
        fontWeight: 700,
        lineHeight: 1.05,
        letterSpacing: "0.14em",
        fontSize: "clamp(17px, 3.1vmin, 30px)",
        textShadow: "0 1px 16px rgba(0,0,0,0.55)"
    },
    loaderSubtitle: {
        marginTop: "0.6em",
        color: "rgba(255,255,255,0.82)",
        fontWeight: 400,
        lineHeight: 1.25,
        letterSpacing: "0.01em",
        fontSize: "clamp(11px, 1.75vmin, 15px)",
        textShadow: "0 1px 12px rgba(0,0,0,0.65)",
        minHeight: "2.5em"
    },
    loaderPercent: {
        position: "absolute",
        bottom: "14px",
        right: "18px",
        zIndex: 13,
        color: "#ffffff",
        fontWeight: 600,
        fontVariantNumeric: "tabular-nums",
        letterSpacing: "0.04em",
        fontSize: "clamp(13px, 2vmin, 18px)",
        textShadow: "0 1px 12px rgba(0,0,0,0.7)",
        pointerEvents: "none"
    }
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

// Safe URL revoke helper
const safeRevokeURL = (url) => {
    if (url && typeof url === 'string' && url.startsWith('blob:')) {
        try {
            URL.revokeObjectURL(url);
        } catch (e) {
            // Ignore revocation errors
        }
    }
};

// ── Mobile upload hardening ─────────────────────────────────────────────
// On phones the File handed over by <input type="file"> is not always a
// readable picture:
//  - Android (Google Photos / Drive / Files picker) can return a File backed
//    by a content provider: still downloading (0 bytes), or no longer
//    readable a moment later (NotReadableError) — the picker's grant is
//    short-lived and resetting the input's value can drop it.
//  - iOS can hand over a HEIC original, or a picture too large to decode.
// Previously the zone accepted it anyway: the <img> stayed blank / broken
// ("a preview, but not the picture") and "Next" then failed in the probe
// with a generic "please try again later", so the user never reached the AI
// question. Now the bytes are copied into memory at pick time and the
// picture must actually decode before it is placed in the zone.

const UPLOAD_DECODE_TIMEOUT_MS = 20000;
const PROBE_TIMEOUT_MS = 20000;

// Reject after `ms` so a decode/probe that never settles can't leave the
// wizard spinning forever.
const withTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(label + " timed out")), ms);
    promise.then(
        (v) => { clearTimeout(id); resolve(v); },
        (e) => { clearTimeout(id); reject(e); }
    );
});

// Read the whole file now, while the picker's permission is still valid,
// and wrap the bytes in an in-memory File (same name / type, so HEIC
// detection by name or MIME keeps working).
const materializeFile = async (file) => {
    let buffer;
    if (typeof file.arrayBuffer === "function") {
        buffer = await file.arrayBuffer();
    } else {
        // Older WebViews without Blob.arrayBuffer()
        buffer = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
            reader.readAsArrayBuffer(file);
        });
    }
    if (!buffer || buffer.byteLength === 0) {
        throw new Error("EMPTY_FILE");
    }
    const name = file.name || "upload";
    const type = file.type || "";
    try {
        return new File([buffer], name, { type, lastModified: file.lastModified || Date.now() });
    } catch (e) {
        // Very old WebViews without the File constructor
        const blob = new Blob([buffer], { type });
        try { blob.name = name; } catch (_) { /* read-only on some engines */ }
        return blob;
    }
};

// Resolve with the picture's natural size once the browser has decoded it
// from `url`; reject when it can't (unsupported format, corrupt, too big).
const verifyDecodable = (url) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
        const width = img.naturalWidth || img.width || 0;
        const height = img.naturalHeight || img.height || 0;
        if (width > 0 && height > 0) resolve({ width, height });
        else reject(new Error("DECODE_EMPTY"));
    };
    img.onerror = () => reject(new Error("DECODE_FAILED"));
    img.src = url;
});

// Check if image is already optimal for pixel art
const checkIfImageIsOptimal = (preview, maxDimension = 160, maxColors = 64) => {
    if (!preview || !preview.width || !preview.height || !preview.data) {
        return false;
    }

    if (preview.width > maxDimension || preview.height > maxDimension) {
        return false;
    }

    const colorSet = new Set();
    const data = preview.data;

    for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a > 0) {
            const colorKey = `${data[i]},${data[i + 1]},${data[i + 2]}`;
            colorSet.add(colorKey);
            if (colorSet.size > maxColors) {
                return false;
            }
        }
    }

    return true;
};

// The AI sliders (transformation, conservation) run AI_SLIDER_MIN …
// AI_SLIDER_MAX (−50 … +50 %) around a default of 0, and their positions go
// to processImageFile as shown: utils/pix2art/AI.js turns them into steps,
// guidance and img2img strength (SLIDER_VALUES there). Shown signed, since
// they read as "more / less than the default": +20, 0, -20.
const signedPercent = (value) => (value > 0 ? "+" + value : String(value));

// Pictures whose longest side is at most this many pixels are treated as
// pixel art for *display* purposes (nearest-neighbour scaling so the pixels
// stay crisp). Photos are always larger than this. The real decision — the
// isArtworkPixelart probe — is made when the user clicks "Next".
const PIXEL_ART_MAX_SIDE = 256;

// Aspect ratios the conversion pipeline understands (the same set the
// "Create image" tab offers). After a crop, the ratio closest to the crop is
// handed to processImageFile so the pipeline does not undo the user's
// framing with its own default (1:1) crop.
const PIPELINE_ASPECT_RATIOS = ["1:1", "4:3", "16:9", "3:4", "9:16"];

const closestPipelineAspectRatio = (width, height) => {
    if (!(width > 0) || !(height > 0)) return "1:1";
    const target = Math.log(width / height);
    let best = PIPELINE_ASPECT_RATIOS[0];
    let bestDistance = Infinity;
    for (const ratio of PIPELINE_ASPECT_RATIOS) {
        const [rw, rh] = ratio.split(":").map(Number);
        const distance = Math.abs(Math.log(rw / rh) - target);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = ratio;
        }
    }
    return best;
};

// Extract image file from event (cross-browser: files, items, and input sources)
const extractImageFile = (event) => {
    // 1. dataTransfer.files (Firefox, Chrome, Edge)
    const dtFiles = event?.dataTransfer?.files;
    if (dtFiles && dtFiles.length > 0) {
        for (let i = 0; i < dtFiles.length; i++) {
            if (dtFiles[i]?.type?.startsWith('image/')) return dtFiles[i];
        }
        if (dtFiles[0]) return dtFiles[0];
    }

    // 2. dataTransfer.items (Safari/WebKit may only expose items)
    const dtItems = event?.dataTransfer?.items;
    if (dtItems && dtItems.length > 0) {
        for (let i = 0; i < dtItems.length; i++) {
            if (dtItems[i]?.kind === 'file' && dtItems[i]?.type?.startsWith('image/')) {
                const file = dtItems[i].getAsFile?.();
                if (file) return file;
            }
        }
        for (let i = 0; i < dtItems.length; i++) {
            if (dtItems[i]?.kind === 'file') {
                const file = dtItems[i].getAsFile?.();
                if (file) return file;
            }
        }
    }

    // 3. Standard <input type="file"> sources
    const inputFiles = event?.target?.files ||
        event?.srcElement?.files ||
        event?.currentTarget?.files ||
        event?.path?.[0]?.files ||
        [];

    for (let i = 0; i < inputFiles.length; i++) {
        if (inputFiles[i]?.type?.startsWith('image/')) return inputFiles[i];
    }
    return inputFiles[0] || null;
};

// Image files the upload zone accepts, by extension. Only consulted for files
// whose MIME type isn't an image/* one — e.g. HEIC photos copied in a file
// manager, which browsers often hand over untyped (the file input's accept
// list names .heic/.heif explicitly for the same reason).
const IMAGE_FILE_NAME_PATTERN = /\.(png|jpe?g|gif|webp|bmp|avif|svg|heic|heif)$/i;

// File-picker filter. On iOS, a picker limited to image/* gets HEIC photos
// already converted to JPEG by the system; naming .heic/.heif makes it hand
// over the HEIC original, which must then be decoded in WASM (slow and
// memory-hungry for a 24–48 MP photo). Desktop pickers still need the
// extensions to show untyped .heic files, so they keep them.
const IS_IOS = typeof navigator !== "undefined" && (
    /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) // iPadOS
);
const UPLOAD_ACCEPT = IS_IOS ? "image/*" : "image/*,.heic,.heif";

const isImageFile = (file) => !!file && (
    (typeof file.type === 'string' && file.type.startsWith('image/')) ||
    (typeof file.name === 'string' && IMAGE_FILE_NAME_PATTERN.test(file.name))
);

// Extract an image file from a clipboard `paste` event, or null when the
// clipboard holds no image (plain text, HTML, non-image files…). Unlike
// extractImageFile (drop / file input) this never falls back to the first
// non-image file: a paste is only taken over when it clearly is an image.
const extractClipboardImageFile = (event) => {
    const clipboard = event?.clipboardData;
    if (!clipboard) return null;

    // 1. items — a bitmap from a screenshot tool or a browser's "Copy image"
    //    arrives here as a kind: 'file' entry (Chrome, Firefox, Safari)
    const items = clipboard.items;
    if (items && items.length > 0) {
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item?.kind !== 'file') continue;
            const file = item.getAsFile?.();
            if (isImageFile(file)) return file;
        }
    }

    // 2. files — an image file copied in the OS file manager (Explorer, Finder)
    const files = clipboard.files;
    if (files && files.length > 0) {
        for (let i = 0; i < files.length; i++) {
            if (isImageFile(files[i])) return files[i];
        }
    }

    return null;
};

// ============================================================================
// AI STYLE PRESETS
// ============================================================================
// Offered as a radio list in the "Transform your picture with AI?" dialog,
// with the Turbo checkbox under it. `value` is passed verbatim to
// processImageFile as its `style` argument (selects the LoRA); `labelKey` is
// resolved with t() at render time. Array order is display order and the
// first entry is the default selection. "homm" is a painting style:
// utils/pix2art/AI.js runs it with fewer steps and less guidance, style and
// image strength (STYLE_OFFSETS there).
// ImageWizard keeps an identical copy — change both together.

const AI_STYLES = [
    { value: "retroart", labelKey: "words.retro_art" },
    { value: "lucasart", labelKey: "words.lucasart_style" },
    { value: "vga",      labelKey: "words.vga_style" },
    { value: "homm",     labelKey: "words.homm_style" }
];
const DEFAULT_AI_STYLE = AI_STYLES[0].value;

// ============================================================================
// STATE REDUCER
// ============================================================================

// The upload zone's message under the upload button. Kept in state as a tk()
// descriptor (never as English text, never as a t() result) and resolved with
// tx() where UploadZone renders it, so it follows the active language.
const UPLOAD_MESSAGE_DEFAULT = tk("components.new_post.we_don_t_store_uploaded_images");
// Under the upload button while a store build checks a new picture (STORE_GATE).
const UPLOAD_MESSAGE_CHECKING = tk("components.store_policy.checking_the_picture");

const initialState = {
    // Wizard state
    tabValue: 0,
    currentStep: 0,

    // Form data
    title: "",
    description: "",
    tags: [],
    nsfw: false,

    // Validation errors
    validationErrors: {},
    touched: {
        title: false,
        description: false,
        tags: false,
        ai: false
    },

    // Image settings
    preferredSize: "L",
    aspectRatio: "1:1",
    transformationPercent: AI_SLIDER_DEFAULT,
    fidelityPercent: AI_SLIDER_DEFAULT,
    // Radio selection and Turbo checkbox in the AI dialog. Like the other
    // image settings they survive RESET_UPLOAD (back to step 0 keeps the
    // user's last choice) and go back to the defaults on RESET (dialog
    // closed). Turbo renders one 768 px tile instead of the 1280 px pass,
    // about 4x faster.
    aiStyle: DEFAULT_AI_STYLE,
    aiTurbo: false,

    // AI disclosure, published as json_metadata.oc and json_metadata.ai
    // (utils/ai_provenance.js).
    //  - aiProcess: what the pipeline ran for the current result, { type,
    //    model }, as processImageFile reports it (NO_AI for pixel art taken
    //    as is). Replaced by every result, dropped with it.
    //  - aiUsed: the "AI used" field. Every result pre-fills it with its
    //    model (aiUsedPrefill keeps that value) in place of the previous
    //    one, keeping whatever the author wrote of their own (prefillAiUsed).
    //  - ocChoice: the author's "Original content" switch, null until they
    //    touch it; aiDeclaredByFile: the picked file's own metadata says it
    //    was made or edited with AI, which turns the switch off meanwhile.
    //    Both belong to the picture: a new pick or a removal clears them.
    // Unlike the image settings above, none survives RESET_UPLOAD without
    // `keepInput`.
    aiProcess: NO_AI,
    aiUsed: "",
    aiUsedPrefill: "",
    ocChoice: null,
    aiDeclaredByFile: false,

    // Canvas/preview data
    preview: null,
    previewCache: {},
    quantizedData: null,
    // The picture as finished in the pixel editor ("Open editor") and its
    // layered project, so the editor reopens where the user left it. While
    // set, it is what the post shows, encodes, downloads and publishes —
    // over the quantized picture and the chosen size. "Reset" drops it.
    editedData: null,
    editedProject: null,
    pixelEditorOpen: false,
    base64: "",
    processorData: null,
    availableSizes: [],

    // UI states
    dropzoneActive: false,
    message: UPLOAD_MESSAGE_DEFAULT,
    inputFileUrl: "",
    inputFile: null,
    // The upload as picked (after HEIC normalisation) and the crop/rotation
    // last applied to it in ImageEditor. `inputFile` is what gets converted:
    // the original, or the edited copy when `editParams` is set. Keeping the
    // original lets the editor reopen non-destructively and "Reset" go back
    // to the untouched picture.
    uploadOriginal: null,
    editParams: null,
    editorOpen: false,
    // True while "Next" runs the pixel-art probe on the picked picture.
    isProbing: false,
    showingOriginal: false,
    preloading: false,
    preloadProgress: 0,
    isGenerating: false,
    isImageOptimal: false,
    canvasKey: 0,
    isPublishing: false,

    // Dialog states
    closeConfirmOpen: false,
    useAiOpen: false,
    quantizeDialogOpen: false,
    licenseCustomizationOpen: false,

    // Quantize settings
    quantizeDownscale: 4,
    quantizeColors: 64,

    // License
    //
    // Both fields are initialised to shape-compatible placeholders rather
    // than null. Publish payloads that contain `null` or `undefined` nested
    // fields produce non-deterministic JSON (key order, omitted keys) which
    // caused comment-op signatures to diverge from the serialized bytes the
    // chain reconstructs — the "Missing Posting Authority" error on publish.
    //
    // The mount effect then overwrites licenseCustomization with the real
    // value from resolveDefaultLicense() — the default license configured in
    // Settings, or the base defaults when none is set — but even if publish
    // fires before that effect runs, the placeholder below is already a
    // complete, serialisable object.
    licenseBase: null,
    licenseCustomization: {
        version: '1.0',
        isCustomized: false,
        rightsConfiguration: { holderRights: {}, visitorRights: {} },
        royaltyPercentage: 0,
        governingLaw: { jurisdiction: '' },
    },

    // Process tracking
    processName: "Click to upload",
    processStart: 0,
    processFinish: 0
};

const actionTypes = {
    SET_FIELD: 'SET_FIELD',
    SET_MULTIPLE: 'SET_MULTIPLE',
    RESET: 'RESET',
    RESET_UPLOAD: 'RESET_UPLOAD',
    SET_PREVIEW_DATA: 'SET_PREVIEW_DATA',
    CACHE_PREVIEW: 'CACHE_PREVIEW',
    SET_PROCESS: 'SET_PROCESS',
    INCREMENT_CANVAS_KEY: 'INCREMENT_CANVAS_KEY',
    SET_VALIDATION_ERROR: 'SET_VALIDATION_ERROR',
    CLEAR_VALIDATION_ERROR: 'CLEAR_VALIDATION_ERROR',
    SET_TOUCHED: 'SET_TOUCHED',
    VALIDATE_ALL: 'VALIDATE_ALL',
    GO_TO_STEP: 'GO_TO_STEP'
};

const reducer = (state, action) => {
    switch (action.type) {
        case actionTypes.SET_FIELD:
            return { ...state, [action.field]: action.value };

        case actionTypes.SET_MULTIPLE:
            return { ...state, ...action.payload };

        case actionTypes.RESET:
            return {
                ...initialState,
                licenseBase: action.licenseBase,
                licenseCustomization: action.defaultCustomization
            };

        case actionTypes.RESET_UPLOAD: {
            // Reset only upload-related state, preserving settings. With
            // `keepInput` the picked picture (its edit, and what is known of
            // its origin) stays in the zone — used by "Back" from Adjust so
            // the user can crop again or answer the AI question differently
            // without re-uploading.
            const input = action.keepInput
                ? {
                    inputFileUrl: state.inputFileUrl,
                    inputFile: state.inputFile,
                    uploadOriginal: state.uploadOriginal,
                    editParams: state.editParams,
                    ocChoice: state.ocChoice,
                    aiDeclaredByFile: state.aiDeclaredByFile
                }
                : {
                    inputFileUrl: "",
                    inputFile: null,
                    uploadOriginal: null,
                    editParams: null,
                    ocChoice: null,
                    aiDeclaredByFile: false,
                    aiUsed: "",
                    aiUsedPrefill: ""
                };
            return {
                ...state,
                ...input,
                // The conversion result is dropped, and what made it with it.
                // With keepInput, "AI used" stays as it is: the next result
                // swaps its own pre-fill in, keeping the author's words.
                aiProcess: NO_AI,
                currentStep: 0,
                preview: null,
                previewCache: {},
                quantizedData: null,
                editedData: null,
                editedProject: null,
                pixelEditorOpen: false,
                base64: "",
                processorData: null,
                availableSizes: [],
                showingOriginal: false,
                preloading: false,
                preloadProgress: 0,
                isGenerating: false,
                isImageOptimal: false,
                isProbing: false,
                editorOpen: false,
                useAiOpen: false,
                canvasKey: 0,
                quantizeDialogOpen: false,
                quantizeDownscale: 4,
                quantizeColors: 64,
                message: UPLOAD_MESSAGE_DEFAULT,
                processName: "Click to upload",
                processStart: 0,
                processFinish: 0
            };
        }

        case actionTypes.SET_PREVIEW_DATA: {
            // What made this result (processImageFile's `ai`), and the "AI
            // used" field pre-filled from it: the author's own words stay,
            // the AI the app ran replaces the one it ran before.
            const aiProcess = action.aiProcess || NO_AI;
            const prefill = aiProcess.model || "";
            const aiUsed = prefillAiUsed(state.aiUsed, state.aiUsedPrefill, prefill);
            // Whether the field is now valid depends on this result (it is
            // required once the app ran AI): re-check it rather than show a
            // stale verdict.
            const otherErrors = { ...state.validationErrors };
            delete otherErrors.ai;
            const aiCheck = validateAiUsed(aiUsed, aiProcess.type !== AI_TYPE.NONE);
            return {
                ...state,
                preview: action.preview,
                previewCache: { [action.sizeName]: action.preview },
                editedData: null,
                editedProject: null,
                processorData: action.processorData,
                aiProcess,
                aiUsed,
                aiUsedPrefill: prefill,
                validationErrors: aiCheck.valid ? otherErrors : { ...otherErrors, ai: aiCheck.error },
                availableSizes: action.availableSizes,
                title: action.title || state.title,
                currentStep: 1,
                processName: "Click to upload",
                processStart: 0,
                processFinish: 0,
                isGenerating: false,
                canvasKey: state.canvasKey + 1
            };
        }

        case actionTypes.CACHE_PREVIEW:
            return {
                ...state,
                previewCache: { ...state.previewCache, [action.sizeName]: action.preview },
                preview: action.setAsCurrent ? action.preview : state.preview,
                canvasKey: action.setAsCurrent ? state.canvasKey + 1 : state.canvasKey
            };

        case actionTypes.SET_PROCESS:
            return {
                ...state,
                processName: action.name,
                processStart: action.start,
                processFinish: action.finish
            };

        case actionTypes.INCREMENT_CANVAS_KEY:
            return { ...state, canvasKey: state.canvasKey + 1 };

        case actionTypes.SET_VALIDATION_ERROR:
            return {
                ...state,
                validationErrors: {
                    ...state.validationErrors,
                    [action.field]: action.error
                }
            };

        case actionTypes.CLEAR_VALIDATION_ERROR:
            const newErrors = { ...state.validationErrors };
            delete newErrors[action.field];
            return { ...state, validationErrors: newErrors };

        case actionTypes.SET_TOUCHED:
            return {
                ...state,
                touched: {
                    ...state.touched,
                    [action.field]: true
                }
            };

        case actionTypes.VALIDATE_ALL:
            return {
                ...state,
                validationErrors: action.errors,
                touched: {
                    title: true,
                    description: true,
                    tags: true,
                    ai: true
                }
            };

        case actionTypes.GO_TO_STEP:
            return {
                ...state,
                currentStep: action.step,
                canvasKey: state.canvasKey + 1 // Increment to trigger re-render
            };

        default:
            return state;
    }
};

// ============================================================================
// MEMOIZED SUBCOMPONENTS
// ============================================================================

// ── AI conversion loader: copy + sparkle layout ────────────────────────────

// Primary status word at the centre of the spinner (replaces the old
// "COMPUTE"). Single static label — swap the key here. The English source
// text lives in locales/en.js under components.new_post ("Pixifying"); the
// loaderTitle class uppercases it via CSS so every locale stays consistent.
const LOADER_TITLE_KEY = "components.new_post.pixifying";

// Light, rotating sub-line under the title (replaces the old static
// "AI CONVERT"). One is chosen at random to start, then they cycle every
// LOADER_QUIP_MS while the conversion runs. These are translation keys —
// resolved with t() at render time so they follow the active language
// (UploadZone already subscribes via useLanguage()). Keep the copy short —
// it sits inside the ring and wraps to ~2 lines at most.
const LOADER_QUIP_KEYS = [
    "components.new_post.teaching_pixels_some_manners",
    "components.new_post.summoning_tiny_squares",
    "components.new_post.convincing_the_ai_it_went_to_art",
    "components.new_post.herding_stray_pixels",
    "components.new_post.mixing_the_perfect_palette",
    "components.new_post.downscaling_but_make_it_fashion",
    "components.new_post.negotiating_with_the_colour_wheel",
    "components.new_post.polishing_every_little_square",
    "components.new_post.sprinkling_some_8_bit_magic",
    "components.new_post.adding_a_pinch_of_nostalgia",
    "components.new_post.rounding_up_the_right_colours",
    "components.new_post.asking_the_pixels_very_nicely",
    "components.new_post.compressing_reality_gently",
    "components.new_post.buffing_the_retro_shine",
    "components.new_post.almost_suspiciously_pixel_perfect"
];
const LOADER_QUIP_MS = 1900;

// Sparkle positions around the ring, as % of the (square) loader box. Each
// star twinkles on its own delay/duration so the ring shimmers asynchronously.
// `size` is the star's width/height as a % of the box (which is square).
const LOADER_STARS = [
    { top: 13, left: 14, size: 15, delay: 0.0, dur: 2.4 },
    { top: 11, left: 86, size: 11, delay: 0.5, dur: 2.7 },
    { top: 85, left: 17, size: 13, delay: 0.9, dur: 2.5 },
    { top: 70, left: 91, size:  8, delay: 1.4, dur: 2.3 },
    { top:  3, left: 53, size:  9, delay: 0.3, dur: 2.8 },
    { top: 45, left:  3, size:  8, delay: 1.1, dur: 2.5 },
    { top: 30, left: 96, size:  7, delay: 0.7, dur: 2.9 },
    { top: 95, left: 47, size:  9, delay: 1.6, dur: 2.6 }
];

// Concave 4-point "sparkle" glyph (the AI-style twinkle), 0..24 viewBox.
const STAR_PATH = "M12 0.5 Q13.2 10.8 23.5 12 Q13.2 13.2 12 23.5 Q10.8 13.2 0.5 12 Q10.8 10.8 12 0.5 Z";

// ── Drop / paste hint under the upload button ──────────────────────────────
// The shortcut label is interpolated verbatim into the translated sentence
// (components.new_post.drop_an_image_here_or_paste_it_with), so it is never
// translated: ⌘V on Apple platforms, Ctrl+V everywhere else. The hint is only
// shown on keyboard-and-pointer devices — a Ctrl+V hint on a phone is noise.
// Both are computed once at module load; neither can change mid-session.
const IS_APPLE_PLATFORM = (() => {
    if (typeof navigator === "undefined") return false;
    const hints = [navigator.userAgentData?.platform, navigator.platform, navigator.userAgent]
        .filter(Boolean)
        .join(" ");
    return /Mac|iPhone|iPad|iPod/i.test(hints);
})();
const PASTE_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? "⌘V" : "Ctrl+V";
const SHOW_DROP_PASTE_HINT = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(hover: hover) and (pointer: fine)").matches
    : false;

// Upload Zone Component — visual only, drag/drop is handled by a Portal overlay
//
// Three looks, in order of precedence:
//   converting — the AI pixel-art pipeline is running: the picked picture
//                recedes (blurred, dimmed) behind the PIXIFYING loader;
//   loaded     — a picture has been picked and rests in the zone, shown as
//                is, with the edit (crop) and remove buttons pinned to its
//                top-right corner; "Next" in the footer continues;
//   idle       — the upload button, its message and the drop/paste hint.
const UploadZone = memo(({
                             classes,
                             dropzoneActive,
                             inputFileUrl,
                             loading,
                             generating,
                             probing,
                             processName,
                             loadingPercent,
                             message,
                             onFileUpload,
                             onEdit,
                             onRemove,
                             onImageError
                         }) => {
    useLanguage();
    const inputRef = useRef(null);

    const handleButtonClick = useCallback(() => {
        inputRef.current?.click();
    }, []);

    // "Converting" = the AI pixel-art pipeline is running. `loading` is true
    // while there's time left on the current stage; processName flips away from
    // the idle "Click to upload" the moment a stage starts and is reset back
    // (with currentStep -> 1) once a preview exists — so this also covers the
    // brief 0% / 100% windows where `loading` itself is momentarily false.
    // `generating` closes the last gap: it is set the instant the user answers
    // the AI question, before the pipeline reports its first stage.
    const converting = loading || !!generating || (!!processName && processName !== "Click to upload");

    // A picture has been picked and is waiting in the zone.
    const hasImage = !!inputFileUrl;

    // Pixel-art-sized pictures are shown with nearest-neighbour scaling so
    // their pixels stay crisp; photos get normal smooth scaling (the
    // `pixelated` class would make a downscaled photo shimmer).
    const [crispPreview, setCrispPreview] = useState(false);
    const handleImageLoad = useCallback((e) => {
        const el = e?.currentTarget || e?.target;
        const longest = Math.max(el?.naturalWidth || 0, el?.naturalHeight || 0);
        setCrispPreview(longest > 0 && longest <= PIXEL_ART_MAX_SIDE);
    }, []);

    // Rotating funny sub-line. Starts on a random quip, then advances every
    // LOADER_QUIP_MS — but only while converting (no timer runs otherwise).
    const [quipIndex, setQuipIndex] = useState(() => Math.floor(Math.random() * LOADER_QUIP_KEYS.length));
    useEffect(() => {
        if (!converting) return;
        const id = setInterval(() => {
            setQuipIndex((i) => (i + 1) % LOADER_QUIP_KEYS.length);
        }, LOADER_QUIP_MS);
        return () => clearInterval(id);
    }, [converting]);

    const pct = Math.round(Math.min(Math.max(loadingPercent, 0) * 100, 100));

    // Big progress ring geometry (viewBox 0..100). The arc grows with pct; a
    // separate comet layer orbits continuously so it always reads as a spinner.
    const R = 45;
    const C = 2 * Math.PI * R;
    const dashOffset = C * (1 - pct / 100);

    const zoneClassName = dropzoneActive
        ? classes.dropZoneActive
        : hasImage
            ? `${classes.dropZone} ${classes.dropZoneLoaded}`
            : classes.dropZone;

    return (
        <div>
            <div
                style={{ borderRadius: "21px" }}
                className={zoneClassName}
            >
                {hasImage && (
                    <Fade in timeout={300}>
                        <img
                            src={inputFileUrl}
                            className={
                                classes.inputImage
                                + (converting ? " " + classes.inputImageConverting : "")
                                + (crispPreview ? " pixelated" : "")
                            }
                            alt={t("words.input_image")}
                            draggable={false}
                            onLoad={handleImageLoad}
                            onError={onImageError}
                        />
                    </Fade>
                )}
                {hasImage && !converting && (
                    <Fade in timeout={400}>
                        <div className={classes.zoneActions}>
                            <IconButton
                                className={classes.zoneActionButton}
                                size="small"
                                onClick={onEdit}
                                disabled={!!probing}
                                aria-label={t("components.new_post.edit_picture")}
                                title={t("components.new_post.edit_picture")}
                            >
                                <EditIcon fontSize="small" />
                            </IconButton>
                            <IconButton
                                className={classes.zoneActionButton}
                                size="small"
                                onClick={onRemove}
                                disabled={!!probing}
                                aria-label={t("components.new_post.remove_picture")}
                                title={t("components.new_post.remove_picture")}
                            >
                                <CloseIcon fontSize="small" />
                            </IconButton>
                        </div>
                    </Fade>
                )}
                <Input
                    inputRef={inputRef}
                    onChange={onFileUpload}
                    inputProps={{ accept: UPLOAD_ACCEPT }}
                    style={{ display: "none", position: "absolute" }}
                    id="button-file-dialog-secondary"
                    type="file"
                />

                {converting ? (
                    /* ── AI conversion: big centred spinner + sparkles ──────── */
                    (<Fade in timeout={400}>
                        <div className={classes.loaderOverlay}>
                            <div className={classes.loaderSquare}>
                                {/* sparkles bouncing in around the ring */}
                                {LOADER_STARS.map((s, i) => (
                                    <svg
                                        key={i}
                                        className={classes.loaderStar}
                                        viewBox="0 0 24 24"
                                        style={{
                                            top: s.top + "%",
                                            left: s.left + "%",
                                            width: s.size + "%",
                                            height: s.size + "%",
                                            animationDelay: s.delay + "s",
                                            animationDuration: s.dur + "s"
                                        }}
                                    >
                                        <path d={STAR_PATH} fill="currentColor" />
                                    </svg>
                                ))}

                                {/* progress ring (track + determinate arc) */}
                                <svg className={classes.loaderRing} viewBox="0 0 100 100">
                                    <circle
                                        cx="50" cy="50" r={R}
                                        fill="none"
                                        stroke="rgba(255,255,255,0.14)"
                                        strokeWidth="3.2"
                                    />
                                    <circle
                                        cx="50" cy="50" r={R}
                                        fill="none"
                                        stroke="#ffffff"
                                        strokeWidth="3.6"
                                        strokeLinecap="round"
                                        strokeDasharray={C}
                                        strokeDashoffset={dashOffset}
                                        transform="rotate(-90 50 50)"
                                        style={{ transition: "stroke-dashoffset 220ms linear" }}
                                    />
                                </svg>

                                {/* Orbiting comet = the indeterminate spinner. It
                                    only appears once progress reaches 100%, turning
                                    the now-complete ring into a "finalising" spinner.
                                    While progress climbs 0–99% the determinate arc
                                    above carries it alone (no comet). The whole square
                                    SVG spins so the dot/arc track the ring perfectly. */}
                                {pct >= 100 && (
                                    <svg className={classes.loaderComet} viewBox="0 0 100 100">
                                        <path
                                            d="M 34.6 7.7 A 45 45 0 0 1 50 5"
                                            fill="none"
                                            stroke="#ffffff"
                                            strokeWidth="3.6"
                                            strokeLinecap="round"
                                            opacity="0.85"
                                        />
                                        <circle cx="50" cy="5" r="2.9" fill="#ffffff" />
                                    </svg>
                                )}

                                {/* two stacked texts in the centre */}
                                <div className={classes.loaderTextWrap}>
                                    <div className={classes.loaderTitle}>{t(LOADER_TITLE_KEY)}</div>
                                    <Fade key={quipIndex} in appear timeout={450}>
                                        <div className={classes.loaderSubtitle}>
                                            {t(LOADER_QUIP_KEYS[quipIndex])}
                                        </div>
                                    </Fade>
                                </div>
                            </div>

                            {/* progress %, bottom-right */}
                            <div className={classes.loaderPercent}>{pct}%</div>
                        </div>
                    </Fade>)
                ) : hasImage ? null : (
                    /* ── Idle: the upload affordance ────────────────────────── */
                    (<Fade in timeout={600}>
                        <div style={{
                            pointerEvents: processName !== "Click to upload" ? "none" : "auto",
                            transform: "translate(-50%, -50%)",
                            top: "50%",
                            left: "50%",
                            position: "absolute",
                            display: "inline",
                            zIndex: 10
                        }}>
                            <Fade in timeout={600}>
                                <Button
                                    disabled={processName !== "Click to upload"}
                                    onClick={handleButtonClick}
                                >
                                    <span style={{
                                        fontWeight: "bold",
                                        fontSize: "24px",
                                        verticalAlign: "super",
                                        color: "#999",
                                        marginRight: "16px"
                                    }}>
                                        {/* processName is an internal status value. Here (not
                                            converting) it is either the idle "Click to upload"
                                            or empty, so it is only used to pick the label. */}
                                        {processName
                                            ? t("components.new_post.click_to_upload")
                                            : t("components.new_post.upload_image")}
                                    </span>
                                    <AddPhotoAlternateIcon style={{ display: "inline", fontSize: 48, color: "#666" }} />
                                </Button>
                            </Fade>
                            <Fade in timeout={900}>
                                <p style={{ textAlign: "center", color: "#a7a7a7" }}>{tx(message)}</p>
                            </Fade>
                            {SHOW_DROP_PASTE_HINT && (
                                <Fade in timeout={1200}>
                                    <p style={{ textAlign: "center", color: "#777", fontSize: "0.8rem", marginTop: -8 }}>
                                        {t("components.new_post.drop_an_image_here_or_paste_it_with", {
                                            shortcut: PASTE_SHORTCUT_LABEL
                                        })}
                                    </p>
                                </Fade>
                            )}
                        </div>
                    </Fade>)
                )}
            </div>
        </div>
    );
}, (prev, next) => (
    prev.dropzoneActive === next.dropzoneActive &&
    prev.inputFileUrl === next.inputFileUrl &&
    prev.loading === next.loading &&
    prev.generating === next.generating &&
    prev.probing === next.probing &&
    prev.processName === next.processName &&
    prev.loadingPercent === next.loadingPercent &&
    prev.message === next.message &&
    prev.onEdit === next.onEdit &&
    prev.onRemove === next.onRemove &&
    prev.onImageError === next.onImageError
));

// Aspect Ratio Selector Component
const AspectRatioSelector = memo(({ classes, aspectRatio, onAspectRatioChange, disabled }) => {
    useLanguage();
    const handleChange = useCallback((ratio) => () => {
        onAspectRatioChange(ratio);
    }, [onAspectRatioChange]);

    return (
        <Fade in timeout={600}>
            <Box className={classes.aspectRatioContainer}>
                <Grid container spacing={2}>
                    <Grid item xs={4}>
                        <div className={classes.aspectRatioColumn}>
                            <Typography className={classes.aspectRatioLabel}>{t("components.new_post.squared")}</Typography>
                            <ButtonGroup
                                className={classes.aspectRatioButtonGroup}
                                variant={aspectRatio === "1:1" ? "contained" : "outlined"}
                                fullWidth
                                disabled={disabled}
                            >
                                <Button
                                    variant={aspectRatio === "1:1" ? "contained" : "outlined"}
                                    onClick={handleChange("1:1")}
                                >
                                    1:1
                                </Button>
                            </ButtonGroup>
                        </div>
                    </Grid>
                    <Grid item xs={4}>
                        <div className={classes.aspectRatioColumn}>
                            <Typography className={classes.aspectRatioLabel}>{t("components.new_post.landscape")}</Typography>
                            <ButtonGroup
                                className={classes.aspectRatioButtonGroup}
                                variant="outlined"
                                fullWidth
                                disabled={disabled}
                            >
                                <Button
                                    variant={aspectRatio === "4:3" ? "contained" : "outlined"}
                                    onClick={handleChange("4:3")}
                                >
                                    4:3
                                </Button>
                                <Button
                                    variant={aspectRatio === "16:9" ? "contained" : "outlined"}
                                    onClick={handleChange("16:9")}
                                >
                                    16:9
                                </Button>
                            </ButtonGroup>
                        </div>
                    </Grid>
                    <Grid item xs={4}>
                        <div className={classes.aspectRatioColumn}>
                            <Typography className={classes.aspectRatioLabel}>{t("components.new_post.portrait")}</Typography>
                            <ButtonGroup
                                className={classes.aspectRatioButtonGroup}
                                variant="outlined"
                                fullWidth
                                disabled={disabled}
                            >
                                <Button
                                    variant={aspectRatio === "3:4" ? "contained" : "outlined"}
                                    onClick={handleChange("3:4")}
                                >
                                    3:4
                                </Button>
                                <Button
                                    variant={aspectRatio === "9:16" ? "contained" : "outlined"}
                                    onClick={handleChange("9:16")}
                                >
                                    9:16
                                </Button>
                            </ButtonGroup>
                        </div>
                    </Grid>
                </Grid>
            </Box>
        </Fade>
    );
}, (prev, next) => (
    prev.aspectRatio === next.aspectRatio &&
    prev.disabled === next.disabled
));

// Generation Parameters Component
const GenerationParameters = memo(({
                                       classes,
                                       showFidelity,
                                       transformationPercent,
                                       fidelityPercent,
                                       onTransformationChange,
                                       onFidelityChange,
                                       disabled
                                   }) => {
    useLanguage();
    const handleTransformationChange = useCallback((e, value) => {
        onTransformationChange(value);
    }, [onTransformationChange]);

    const handleFidelityChange = useCallback((e, value) => {
        onFidelityChange(value);
    }, [onFidelityChange]);

    return (
        <Fade in timeout={900}>
            <Box className={classes.sliderContainer}>
                <Box
                    sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: "24px",
                        ...(showFidelity && {
                            '@media (min-width: 864px)': {
                                flexDirection: 'row',
                                gap: "32px",
                            },
                        }),
                    }}
                >
                    <Box sx={{ flex: 1 }}>
                        <Typography className={classes.sliderLabel}>{t("components.new_post.transformation_strength", {
                            transformationPercent: signedPercent(transformationPercent)
                        })}</Typography>
                        <Slider
                            value={transformationPercent}
                            onChange={handleTransformationChange}
                            min={AI_SLIDER_MIN}
                            max={AI_SLIDER_MAX}
                            step={10}
                            valueLabelDisplay="auto"
                            valueLabelFormat={(value) => `${signedPercent(value)}%`}
                            disabled={disabled}
                        />
                    </Box>

                    {showFidelity && (
                        <Box sx={{ flex: 1 }}>
                            <Typography className={classes.sliderLabel}>{t("components.new_post.conservation_strength", {
                                fidelityPercent: signedPercent(fidelityPercent)
                            })}</Typography>
                            <Slider
                                value={fidelityPercent}
                                onChange={handleFidelityChange}
                                min={AI_SLIDER_MIN}
                                max={AI_SLIDER_MAX}
                                step={2}
                                valueLabelDisplay="auto"
                                valueLabelFormat={(value) => `${signedPercent(value)}%`}
                                disabled={disabled}
                            />
                        </Box>
                    )}
                </Box>
                {showFidelity && (
                    <Typography className={classes.sliderHint}>
                        {t("components.new_post.for_harmonious_results_use_the_same_value")}
                    </Typography>
                )}
            </Box>
        </Fade>
    );
}, (prev, next) => (
    prev.showFidelity === next.showFidelity &&
    prev.transformationPercent === next.transformationPercent &&
    prev.fidelityPercent === next.fidelityPercent &&
    prev.disabled === next.disabled
));

// Canvas Preview Component - Updated to handle canvas rendering internally
const CanvasPreview = memo(({
                                classes,
                                preview,
                                quantizedData,
                                editedData,
                                preferredSize,
                                availableSizes,
                                preloading,
                                preloadProgress,
                                showingOriginal,
                                hasProcessorData,
                                originalImageData,
                                onSizeChange,
                                onToggleComparison,
                                onApplyQuantize,
                                onCancelQuantize,
                                onDownload,
                                onOpenEditor,
                                onResetEdits,
                                base64Kb,
                                onCanvasReady,
                                canvasKey
                            }) => {
    useLanguage();
    const canvasRef = useRef(null);
    const originalCanvasRef = useRef(null);
    const dataToRender = editedData || quantizedData || preview;

    // Render preview canvas when data changes or component mounts
    useLayoutEffect(() => {
        if (!canvasRef.current || !dataToRender || !dataToRender.width) return;

        const canvas = canvasRef.current;
        const context = canvas.getContext("2d");

        canvas.width = dataToRender.width;
        canvas.height = dataToRender.height;
        context.putImageData(dataToRender, 0, 0);

        // Notify parent that canvas is ready for base64 encoding
        if (onCanvasReady) {
            onCanvasReady(dataToRender);
        }
    }, [dataToRender, canvasKey, onCanvasReady]);

    // Render original canvas when original data is available
    useLayoutEffect(() => {
        if (!originalCanvasRef.current || !originalImageData) return;

        const canvas = originalCanvasRef.current;
        const context = canvas.getContext("2d");

        canvas.width = originalImageData.width;
        canvas.height = originalImageData.height;
        context.putImageData(originalImageData, 0, 0);
    }, [originalImageData, canvasKey]);

    return (
        <div style={{ position: "relative" }}>
            <FormControl component="fieldset" style={{
                padding: "8px 16px 32px 16px",
                margin: "0px 0px -16px 0px",
                borderRadius: "21px 21px 0px 0px",
                background: "#101010",
                width: "100%",
                top: "0px",
                display: "flow",
                zIndex: 0
            }}>
                {editedData ? (
                    <Fade in timeout={600}>
                        <div className={classes.quantizedMessage}>
                            <span style={{ lineHeight: "32px" }}>{t("components.pixel_editor.edits_applied")}</span>
                            <Button variant="text" onClick={onResetEdits}>{t("words.reset", {TUC: true})}</Button>
                        </div>
                    </Fade>
                ) : quantizedData ? (
                    <Fade in timeout={600}>
                        <div className={classes.quantizedMessage}>
                            <span style={{ lineHeight: "32px" }}>{t("words.quantization_applied")}</span>
                            <Button variant="text" onClick={onCancelQuantize}>{t("words.cancel", {TUC: true})}</Button>
                        </div>
                    </Fade>
                ) : availableSizes.length === 1 ? (
                    <Fade in timeout={600}>
                        <p style={{ lineHeight: "32px" }}>{t("components.new_post.your_artwork_is_already_optimized_for_pixel")}</p>
                    </Fade>
                ) : (
                    <RadioGroup
                        row
                        defaultValue="top"
                        aria-label={t("components.new_post.size")}
                        name="SIZE"
                        color="primary"
                        value={preferredSize}
                        onChange={onSizeChange}
                    >
                        {availableSizes.map((size, index) => (
                            <Fade key={size} in timeout={200 * (index + 1)}>
                                <FormControlLabel
                                    value={size}
                                    control={<Radio />}
                                    label={size}
                                />
                            </Fade>
                        ))}
                    </RadioGroup>
                )}
            </FormControl>
            <div className={classes.comparisonContainer + " pixelated"} style={{ width: "100%", marginBottom: 16 }}>

                {hasProcessorData && originalImageData && (
                    <canvas
                        className={classes.comparisonCanvas}
                        ref={originalCanvasRef}
                        width={originalImageData.width}
                        height={originalImageData.height}
                        style={{
                            borderRadius: "21px",
                            width: "100%",
                            opacity: !dataToRender ? 0: 1,
                            position: showingOriginal ? "relative" : "absolute",
                            pointerEvents: showingOriginal ? "auto" : "none",
                            top: 0,
                            left: 0
                        }}
                    />
                )}

                {dataToRender && (
                    <canvas
                        className={classes.comparisonCanvas}
                        ref={canvasRef}
                        width={dataToRender.width}
                        height={dataToRender.height}
                        style={{
                            borderRadius: "21px",
                            width: "100%",
                            opacity: showingOriginal ? 0 : 1,
                            position: showingOriginal ? "absolute" : "relative",
                            pointerEvents: showingOriginal ? "none" : "auto",
                            top: showingOriginal ? 0 : "auto",
                            left: showingOriginal ? 0 : "auto"
                        }}
                    />
                )}

                {preloading && (
                    <div className={classes.loadingIndicator}>
                        <CircularProgress size={12} style={{ color: "#fff" }} />
                        <span>{t("components.new_post.preloading", {
                            round: Math.round(preloadProgress)
                        })}</span>
                    </div>
                )}

                {hasProcessorData && originalImageData && (
                    <IconButton
                        className={classes.comparisonButton}
                        onClick={onToggleComparison}
                        size="small"
                    >
                        <CompareIcon />
                    </IconButton>
                )}
            </div>
            <div style={{
                padding: "64px 8px 16px 8px",
                textAlign: "right",
                position: "absolute",
                borderRadius: "0px 0px 21px 21px",
                background: "linear-gradient(0deg, #101010cf 20%, #10101075 60%, #10101000 90%)",
                width: "100%",
                bottom: "0px",
                zIndex: 10
            }}>
                {/* Quantizing works from the converted picture: it would not
                    keep the editor's changes, so it waits for a Reset. */}
                {!editedData && (
                    <Fade in timeout={600}>
                        <Button variant="text" style={{ color: "#ffffff88" }} onClick={onApplyQuantize}>
                            {quantizedData
                                ? t("components.new_post.adjust", { TUC: true })
                                : t("components.new_post.quantize", { TUC: true })}
                        </Button>
                    </Fade>
                )}
                <Fade in timeout={800}>
                    <Button variant="text" style={{ color: "#ffffff88" }} onClick={onDownload}>{t("components.new_post.download_kb", {
                        base64Kb: formatKb(base64Kb)
                    })}</Button>
                </Fade>
                <Fade in timeout={1000}>
                    <Button
                        variant="contained"
                        color="primary"
                        onClick={onOpenEditor}
                        onMouseEnter={preloadPixelEditor}
                        onFocus={preloadPixelEditor}
                        onTouchStart={preloadPixelEditor}
                    >
                        {t("components.new_post.open_editor")}
                    </Button>
                </Fade>
            </div>
        </div>
    );
}, (prev, next) => (
    prev.preview === next.preview &&
    prev.quantizedData === next.quantizedData &&
    prev.editedData === next.editedData &&
    prev.preferredSize === next.preferredSize &&
    prev.preloading === next.preloading &&
    prev.preloadProgress === next.preloadProgress &&
    prev.showingOriginal === next.showingOriginal &&
    prev.base64Kb === next.base64Kb &&
    prev.availableSizes === next.availableSizes &&
    prev.hasProcessorData === next.hasProcessorData &&
    prev.originalImageData === next.originalImageData &&
    prev.canvasKey === next.canvasKey
));

// License Section Component
const LicenseSection = memo(({
                                 classes,
                                 licenseCustomization,
                                 onOpenLicense
                             }) => {
    useLanguage();
    const isLicenseCustomized = licenseCustomization?.isCustomized;

    const licenseSummary = useMemo(() => {
        if (!licenseCustomization?.rightsConfiguration) {
            return { holderRights: 0, visitorRights: 0, royalty: 0 };
        }

        const holderRights = Object.values(licenseCustomization.rightsConfiguration.holderRights || {})
            .filter(v => v === true).length;
        const visitorRights = Object.values(licenseCustomization.rightsConfiguration.visitorRights || {})
            .filter(v => v === true).length;
        const royalty = licenseCustomization.royaltyPercentage || 0;

        return { holderRights, visitorRights, royalty };
    }, [licenseCustomization]);

    return (
        <div className={classes.licenseSection}>
            <Paper className={classes.licensePaper}>
                <div className={classes.licenseHeader}>
                    <Typography className={classes.licenseTitle}>
                        <GavelIcon />
                        {t("words.nft_license")}
                    </Typography>
                    {isLicenseCustomized && (
                        <Chip
                            icon={<CheckCircleIcon />}
                            label={t("words.configured")}
                            size="small"
                            className={classes.configuredChip}
                        />
                    )}
                </div>

                <Typography variant="body2" style={{ color: "#bbb", marginBottom: 16 }}>
                    {t("components.new_post.configure_usage_rights_and_terms_for_your")}
                </Typography>

                {licenseCustomization && (
                    <div className={classes.licenseSummary}>
                        <div className={classes.licenseStat}>
                            <span className={classes.licenseStatLabel}>{t("components.new_post.holder_rights")}</span>
                            <span className={classes.licenseStatValue}>
                                {t("components.new_post.count_granted", {
                                    granted: { granted: licenseSummary.holderRights }
                                })}
                            </span>
                        </div>
                        <div className={classes.licenseStat}>
                            <span className={classes.licenseStatLabel}>{t("components.new_post.visitor_rights")}</span>
                            <span className={classes.licenseStatValue}>
                                {t("components.new_post.count_granted", {
                                    granted: { granted: licenseSummary.visitorRights }
                                })}
                            </span>
                        </div>
                        <div className={classes.licenseStat}>
                            <span className={classes.licenseStatLabel}>{t("words.royalty")}</span>
                            <span className={classes.licenseStatValue}>
                                {licenseSummary.royalty}%
                            </span>
                        </div>
                        <div className={classes.licenseStat}>
                            <span className={classes.licenseStatLabel}>{t("words.jurisdiction")}</span>
                            <span className={classes.licenseStatValue}>
                                {licenseCustomization.governingLaw?.jurisdiction || t("components.new_post.not_set")}
                            </span>
                        </div>
                    </div>
                )}

                <Button
                    variant="contained"
                    color="primary"
                    fullWidth
                    style={{ marginTop: 8 }}
                    onClick={onOpenLicense}
                >
                    {isLicenseCustomized
                        ? t("components.new_post.edit_license")
                        : t("components.new_post.configure_license")}
                </Button>
            </Paper>
        </div>
    );
}, (prev, next) => (
    prev.licenseCustomization === next.licenseCustomization
));

// The error line under a field (title, description, tags, AI used): white,
// the size of the grey tips, after a white error icon. `error` is a tk()
// descriptor, resolved here with tx() so it follows the active language.
const FieldError = ({ classes, error }) => (
    <Typography className={classes.errorText}>
        <ErrorIcon className={classes.errorIcon} />
        <span>{tx(error)}</span>
    </Typography>
);

// Publish Form Component with Validation
const PublishForm = memo(({
                              classes,
                              title,
                              description,
                              tags,
                              base64,
                              nsfw,
                              licenseCustomization,
                              validationErrors,
                              touched,
                              onTitleChange,
                              onDescriptionChange,
                              onTagsChange,
                              trendingTags,
                              onNsfwChange,
                              nsfwDetecting,
                              nsfwAutoFlagged,
                              oc,
                              ocLocked,
                              ocAutoOff,
                              onOcChange,
                              aiUsed,
                              aiPrefilled,
                              onAiUsedChange,
                              onOpenLicense,
                              onFieldBlur
                          }) => {
    useLanguage();

    // ---- Tag input --------------------------------------------------------
    // The Autocomplete's text input is controlled so that Space and Tab (and
    // whitespace arriving through a paste or a virtual keyboard that emits no
    // Space keydown) commit the pending text as a tag, exactly like Enter.
    const [tagInput, setTagInput] = useState('');

    // Tries to add every token as a tag (lowercased, validated, deduplicated)
    // in a single onTagsChange call. Returns the tokens that were rejected.
    const addTags = (tokens) => {
        const nextTags = [...tags];
        const rejected = [];
        tokens.forEach((token) => {
            const normalized = token.toLowerCase().trim();
            if (!normalized) return;
            if (!validateSingleTag(normalized).valid) {
                rejected.push(token);
            } else if (!nextTags.includes(normalized)) {
                nextTags.push(normalized);
            }
        });
        if (nextTags.length !== tags.length) onTagsChange(nextTags);
        return rejected;
    };

    // Commits every whitespace-terminated token of `text`; anything that cannot
    // be committed (invalid tag) stays in the field so the user can fix it.
    // Returns the text left pending in the field.
    const consumeTagInput = (text) => {
        const tokens = text.split(/\s+/);
        const trailing = tokens.pop(); // text after the last whitespace ('' when it ended with one)
        const pending = addTags(tokens).concat(trailing ? [trailing] : []).join(' ');
        setTagInput(pending);
        return pending;
    };

    const handleTagInputChange = (event, value, reason) => {
        // 'reset' is the Autocomplete clearing the field after a selection or
        // a value change; the field is cleared here only once a tag is added,
        // so an invalid tag is never silently wiped.
        if (reason === 'reset') return;
        const native = event ? (event.nativeEvent || event) : null;
        if (reason === 'input' && /\s/.test(value) && !(native && native.isComposing)) {
            consumeTagInput(value);
            return;
        }
        setTagInput(value);
    };

    const handleTagKeyDown = (event) => {
        const native = event.nativeEvent || event;
        if (native.isComposing || event.which === 229) return; // let the IME finish
        const isSpace = event.key === ' ' || event.key === 'Spacebar';
        const isTab = event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
        if (!isSpace && !isTab) return;
        const value = event.target.value || '';
        if (isSpace) {
            // A tag can never contain a space: Space always means "commit what is typed".
            event.preventDefault();
            consumeTagInput(value + ' ');
            return;
        }
        // Tab commits the pending text and keeps the focus in the field; with
        // nothing to commit it moves the focus as usual (no keyboard trap).
        if (value.trim() && consumeTagInput(value + ' ') !== value) {
            event.preventDefault();
        }
    };

    const titleCharCount = title.length;
    const descriptionCharCount = description.length;

    // charCounterWarning / charCounterError only set the colour: they go on
    // top of charCounter, so a counter keeps its size near or past the limit.
    const getTitleCharCounterClass = () => {
        if (titleCharCount > VALIDATION.TITLE_MAX_LENGTH) return `${classes.charCounter} ${classes.charCounterError}`;
        if (titleCharCount > VALIDATION.TITLE_MAX_LENGTH * 0.8) return `${classes.charCounter} ${classes.charCounterWarning}`;
        return classes.charCounter;
    };

    const getDescriptionCharCounterClass = () => {
        if (descriptionCharCount > VALIDATION.DESCRIPTION_MAX_LENGTH) return `${classes.charCounter} ${classes.charCounterError}`;
        if (descriptionCharCount > VALIDATION.DESCRIPTION_MAX_LENGTH * 0.8) return `${classes.charCounter} ${classes.charCounterWarning}`;
        return classes.charCounter;
    };

    const aiCharCount = aiUsed.length;

    const getAiCharCounterClass = () => {
        if (aiCharCount > VALIDATION.AI_MAX_LENGTH) return `${classes.charCounter} ${classes.charCounterError}`;
        if (aiCharCount > VALIDATION.AI_MAX_LENGTH * 0.8) return `${classes.charCounter} ${classes.charCounterWarning}`;
        return classes.charCounter;
    };

    return (
        <Fade in timeout={300}>
            <div>
                <TextField
                    style={{ marginTop: 8 }}
                    value={title}
                    fullWidth
                    label={t("components.new_post.title")}
                    variant="outlined"
                    onChange={onTitleChange}
                    onBlur={() => onFieldBlur('title')}
                    error={touched.title && !!validationErrors.title}
                    className={touched.title && validationErrors.title ? classes.errorField : ''}
                    inputProps={{ maxLength: VALIDATION.TITLE_MAX_LENGTH + 10 }}
                />
                <Box display="flex" justifyContent="space-between" alignItems="flex-start">
                    {touched.title && validationErrors.title ? (
                        <FieldError classes={classes} error={validationErrors.title} />
                    ) : <span />}
                    <Typography className={getTitleCharCounterClass()}>
                        {titleCharCount}/{VALIDATION.TITLE_MAX_LENGTH}
                    </Typography>
                </Box>
                <ToxicityWatcher text={title} label="title" />

                <TextField
                    style={{ marginTop: 16 }}
                    label={t("components.new_post.content")}
                    multiline
                    rows={1}
                    defaultValue={base64}
                    variant="filled"
                    disabled
                    fullWidth
                />
                <Box display="flex" justifyContent="space-between" alignItems="flex-start">
                    <Typography className={classes.hintText}>
                        {t("components.new_post.encoded_image")}
                    </Typography>
                    <Typography className={classes.charCounter}>
                        {base64 ? `${formatKb(base64.length / 1000 * 3 / 4)} kB` : ''}
                    </Typography>
                </Box>
                <TextField
                    style={{ marginTop: 16 }}
                    label={t("components.new_post.description_optional")}
                    multiline
                    minRows={6}
                    value={description}
                    onChange={onDescriptionChange}
                    onBlur={() => onFieldBlur('description')}
                    variant="outlined"
                    fullWidth
                    error={touched.description && !!validationErrors.description}
                    className={touched.description && validationErrors.description ? classes.errorField : ''}
                    inputProps={{ maxLength: VALIDATION.DESCRIPTION_MAX_LENGTH + 100 }}
                />
                <Box display="flex" justifyContent="space-between" alignItems="flex-start">
                    {touched.description && validationErrors.description ? (
                        <FieldError classes={classes} error={validationErrors.description} />
                    ) : <span />}
                    <Typography className={getDescriptionCharCounterClass()}>
                        {descriptionCharCount}/{VALIDATION.DESCRIPTION_MAX_LENGTH}
                    </Typography>
                </Box>
                <ToxicityWatcher text={description} label="description" />

                <Box style={{ marginTop: 16, marginBottom: 8 }}>
                    <Autocomplete
                        multiple
                        freeSolo
                        classes={{ paper: classes.tagPopper }}
                        value={tags}
                        inputValue={tagInput}
                        onInputChange={handleTagInputChange}
                        onChange={(e, newValue, reason) => {
                            if (reason === 'select-option' || reason === 'create-option') {
                                const lastTag = newValue[newValue.length - 1];
                                const raw = typeof lastTag === 'string' ? lastTag : (lastTag && lastTag.label || '');
                                if (addTags([raw]).length === 0) setTagInput('');
                            } else if (reason === 'remove-option') {
                                onTagsChange(newValue.filter(t => typeof t === 'string'));
                            } else if (reason === 'clear') {
                                onTagsChange([]);
                            }
                        }}
                        filterOptions={(options, params) => {
                            const input = (params.inputValue || '').toLowerCase().trim();
                            if (!input) return [];
                            const pool = [...new Set([...trendingTags, ...SUGGESTED_TAGS])];
                            const filtered = pool
                                .filter(t => t.startsWith(input) && !tags.includes(t) && t !== input)
                                .slice(0, 4);
                            const inputValid = validateSingleTag(input).valid;
                            const result = [];
                            if (input && !tags.includes(input)) {
                                result.push({ label: input, isCustom: true, disabled: !inputValid });
                            }
                            filtered.forEach(t => result.push({ label: t, isCustom: false, disabled: false }));
                            return result;
                        }}
                        getOptionLabel={(option) => typeof option === 'string' ? option : option.label || ''}
                        getOptionDisabled={(option) => typeof option === 'object' && option.disabled}
                        renderOption={(option) => (
                            <span style={{ opacity: option.disabled ? 0.75 : 1 }}>
                                <span style={{ color: '#666', marginRight: 2 }}>#</span>{option.label}
                                {option.isCustom && !option.disabled && <span style={{ color: '#888', marginLeft: 8, fontSize: 12 }}>{t("components.new_post.new_tag")}</span>}
                                {option.disabled && <span style={{ color: '#888', marginLeft: 8, fontSize: 12 }}>{t("components.new_post.must_start_with_a_letter_min_4")}</span>}
                            </span>
                        )}
                        options={SUGGESTED_TAGS}
                        renderTags={(value, getTagProps) =>
                            value.map((tag, index) => (
                                <Chip key={tag} label={<span><span style={{ color: '#888', marginRight: 2 }}>#</span>{tag}</span>} {...getTagProps({ index })} />
                            ))
                        }
                        renderInput={(params) => (
                            <TextField
                                {...params}
                                inputProps={{ ...params.inputProps, onKeyDown: handleTagKeyDown }}
                                variant="outlined"
                                label={t("words.tags")}
                                placeholder={tags.length < VALIDATION.TAGS_MAX_COUNT ? t("components.new_post.add_tag_and_press_space_or_enter") : ""}
                                onBlur={() => onFieldBlur('tags')}
                                error={touched.tags && !!validationErrors.tags}
                                className={touched.tags && validationErrors.tags ? classes.errorField : ''}
                            />
                        )}
                    />
                    <Box display="flex" justifyContent="space-between" alignItems="flex-start" mt={0.5}>
                        {touched.tags && validationErrors.tags ? (
                            <FieldError classes={classes} error={validationErrors.tags} />
                        ) : (
                            <Typography className={classes.charCounter} style={{ color: '#666' }}>
                                {t("components.new_post.tags_lowercase_no_dots_min_4_chars")}
                            </Typography>
                        )}
                        <Typography className={tags.length > VALIDATION.TAGS_MAX_COUNT ? `${classes.charCounter} ${classes.charCounterError}` : classes.charCounter}>
                            {tags.length}/{VALIDATION.TAGS_MAX_COUNT}
                        </Typography>
                    </Box>
                </Box>

                <Box className={classes.nsfwSwitch}>
                    {/* No NSFW switch in a store build: mature content can't
                        be posted there at all (see STORE_GATE), so there is
                        nothing to mark. The "Original content" switch stays. */}
                    {!STORE_GATE && <React.Fragment>
                        <FormControlLabel
                            control={
                                <Switch
                                    checked={nsfw}
                                    onChange={onNsfwChange}
                                    color="primary"
                                />
                            }
                            label={
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                {t("words.not_safe_for_work")}
                                    {nsfwDetecting && (
                                        <CircularProgress size={12} thickness={5} style={{ color: '#888' }} />
                                    )}
                            </span>
                            }
                        />
                        <Typography variant="caption" style={{ color: nsfwAutoFlagged ? '#aaa' : '#888', display: 'block', marginLeft: 48 }}>
                            {nsfwDetecting
                                ? t("components.new_post.analyzing_image_for_sensitive_content")
                                : nsfwAutoFlagged
                                    ? t("components.new_post.automatically_flagged_from_image_analysis")
                                    // same sentence as EditPostDialog's NSFW switch: its key is reused
                                    : t("components.edit_post_dialog.enable_this_if_your_content_contains_mature")}
                        </Typography>
                    </React.Fragment>}

                    {/* Original content (json_metadata.oc): the picture was
                        the author's own real picture before any style
                        transformation. Locked off for a generation, which
                        starts from no picture; off while the file declares
                        AI, until the author turns it back on. */}
                    <FormControlLabel
                        style={{ marginTop: 8 }}
                        control={
                            <Switch
                                checked={oc}
                                onChange={onOcChange}
                                disabled={ocLocked}
                                color="primary"
                            />
                        }
                        label={t("components.new_post.original_content")}
                    />
                    <Typography variant="caption" style={{ color: ocAutoOff ? '#aaa' : '#888', display: 'block', marginLeft: 48 }}>
                        {ocLocked
                            ? t("components.new_post.oc_generated")
                            : ocAutoOff
                                ? t("components.new_post.oc_file_declares_ai")
                                : t("components.new_post.oc_hint")}
                    </Typography>
                </Box>

                {/* AI used (json_metadata.ai): which AI made or transformed
                    the picture, in the author's words. Pre-filled with what
                    the app ran, and required then. */}
                <TextField
                    value={aiUsed}
                    fullWidth
                    label={t("components.new_post.ai_used")}
                    variant="outlined"
                    onChange={onAiUsedChange}
                    onBlur={() => onFieldBlur('ai')}
                    error={touched.ai && !!validationErrors.ai}
                    className={touched.ai && validationErrors.ai ? classes.errorField : ''}
                    inputProps={{ maxLength: VALIDATION.AI_MAX_LENGTH + 10 }}
                />
                <Box display="flex" justifyContent="space-between" alignItems="flex-start" style={{ marginBottom: 16 }}>
                    {touched.ai && validationErrors.ai ? (
                        <FieldError classes={classes} error={validationErrors.ai} />
                    ) : (
                        <Typography className={classes.hintText} style={{ color: '#666' }}>
                            {aiPrefilled
                                ? t("components.new_post.ai_used_prefilled")
                                : t("components.new_post.ai_used_hint")}
                        </Typography>
                    )}
                    <Typography className={getAiCharCounterClass()}>
                        {aiCharCount}/{VALIDATION.AI_MAX_LENGTH}
                    </Typography>
                </Box>

                <LicenseSection
                    classes={classes}
                    licenseCustomization={licenseCustomization}
                    onOpenLicense={onOpenLicense}
                />
            </div>
        </Fade>
    );
}, (prev, next) => (
    prev.title === next.title &&
    prev.description === next.description &&
    prev.tags === next.tags &&
    prev.base64 === next.base64 &&
    prev.nsfw === next.nsfw &&
    prev.nsfwDetecting === next.nsfwDetecting &&
    prev.nsfwAutoFlagged === next.nsfwAutoFlagged &&
    prev.oc === next.oc &&
    prev.ocLocked === next.ocLocked &&
    prev.ocAutoOff === next.ocAutoOff &&
    prev.aiUsed === next.aiUsed &&
    prev.aiPrefilled === next.aiPrefilled &&
    prev.licenseCustomization === next.licenseCustomization &&
    prev.validationErrors === next.validationErrors &&
    prev.touched === next.touched
));

// ============================================================================
// MAIN COMPONENT
// ============================================================================

function NewPost(props) {
    const { classes, open, onClose, api } = props;
    // The dialog chrome below renders t() itself (the memoized subcomponents
    // subscribe on their own).
    useLanguage();

    // Use reducer for complex state management
    const [state, dispatch] = useReducer(reducer, initialState);

    // Refs
    const quantizePreviewCanvasRef = useRef(null);
    const debounceTimeoutRef = useRef(null);
    const preloadTimeoutRef = useRef(null);
    const mountedRef = useRef(true);
    const previousInputUrlRef = useRef(null);
    // Bumped on every pick / removal so a slow, superseded upload can't land
    // in the zone after a newer one (see processFileUpload).
    const uploadTokenRef = useRef(0);
    // Same idea for the "Next" probe (see handleContinueWithUpload).
    const probeTokenRef = useRef(0);
    const dragCounterRef = useRef(0);
    const currentStepRef = useRef(0);
    const inputFileRef = useRef(null);
    const processFileUploadRef = useRef(null);
    // True from a clipboard paste until processFileUpload settles, so a quick
    // double Ctrl+V can't start two conversions of the same image.
    const pasteInFlightRef = useRef(false);
    // Default NFT license (Settings → Licensing). `defaultLicenseRef` holds the
    // stored value last applied — undefined until the first fill — so the
    // settings stream is deduped by value (every read deserializes a fresh
    // object). `licenseTouchedRef` is set once the user edits THIS draft's
    // license by hand: from then on a default saved in Settings waits for the
    // next draft (resetProps clears it) instead of overwriting their choice.
    const defaultLicenseRef = useRef(undefined);
    const licenseTouchedRef = useRef(false);

    // Drag overlay state
    const [isDraggingFile, setIsDraggingFile] = useState(false);

    // Trending tags for suggestions
    const [trendingTags, setTrendingTags] = useState([]);

    // Loading progress tick (for animation)
    const [loadingTick, setLoadingTick] = useState(0);

    // ── NSFW auto-detection (final step) ────────────────────────────────
    // Transient UI flags surfaced in PublishForm. Not part of the publish
    // payload, so kept as local state rather than in the reducer.
    const [nsfwDetecting, setNsfwDetecting] = useState(false);
    const [nsfwAutoFlagged, setNsfwAutoFlagged] = useState(false);
    // Content hash of the image we last auto-classified (so we re-suggest only
    // when the image actually changes), and a guard so a manual switch toggle
    // always wins over the auto-suggestion. Refs persist across the dialog's
    // open/close cycles (this component isn't unmounted between posts), so they
    // are reset when the dialog closes — see the effect below.
    const nsfwDetectedKeyRef = useRef(null);
    const nsfwUserOverrideRef = useRef(false);

    // Destructure state for convenience
    const {
        tabValue, currentStep, title, description, tags, nsfw, preferredSize, aspectRatio,
        transformationPercent, fidelityPercent, preview, previewCache, quantizedData,
        editedData, editedProject, pixelEditorOpen,
        base64, processorData, availableSizes, dropzoneActive, message, inputFileUrl,
        inputFile, uploadOriginal, editParams, editorOpen, isProbing,
        showingOriginal, preloading, preloadProgress, isGenerating,
        canvasKey, closeConfirmOpen, useAiOpen, aiStyle, aiTurbo, quantizeDialogOpen,
        licenseCustomizationOpen, quantizeDownscale, quantizeColors,
        licenseBase, licenseCustomization, processName, processStart, processFinish,
        validationErrors, touched, isPublishing,
        aiProcess, aiUsed, ocChoice, aiDeclaredByFile
    } = state;

    // Computed values
    const now = Date.now();
    const totalTimeMs = processFinish - processStart;
    const spentTimeMs = now - processStart;
    const loadingPercent = totalTimeMs > 0 ? Math.min(spentTimeMs / totalTimeMs, 1) : 0;
    const loading = totalTimeMs > spentTimeMs && totalTimeMs > 0;
    const base64Kb = ((base64 || "").length || 0) / 1000 * 3 / 4;

    // AI disclosure as the Post step shows it and the post records it
    // (json_metadata.oc / .ai). Original content: never for a generation,
    // which starts from no picture; else the author's switch; else off when
    // the file declares AI, on otherwise. "AI used" is required once the app
    // itself ran an AI step.
    const ocLocked = aiProcess.type === AI_TYPE.GENERATION;
    const oc = ocLocked ? false : (ocChoice !== null ? ocChoice : !aiDeclaredByFile);
    const ocAutoOff = !ocLocked && ocChoice === null && aiDeclaredByFile;
    const aiRequired = aiProcess.type !== AI_TYPE.NONE;

    // Check if form is valid for publishing
    const isFormValid = useMemo(() => {
        const validation = validateAllFields(title, description, tags, aiUsed, aiRequired);
        return validation.valid && base64;
    }, [title, description, tags, aiUsed, aiRequired, base64]);

    // Whether the dialog holds an image the user would lose by closing it:
    // a picture picked in the upload zone (it stays in the draft on the
    // "Create image" tab too), one being converted or generated right now,
    // or a conversion result (every step past "Create" shows one). Closing
    // only asks "Are you sure?" when this is true — see handleRequestClose.
    const hasImage = currentStep > 0 || !!inputFile || !!isGenerating;

    // ========================================================================
    // EFFECTS
    // ========================================================================

    // Initialize the license on mount and keep it on the default from Settings.
    //
    // This component stays mounted between posts, so a one-shot init would
    // miss a default license configured after boot (and, on a cold settings
    // cache, the one already stored). The draft therefore follows the settings
    // stream: the stored `default_license` (null = standard terms) is resolved
    // against the current license base — see utils/default_license.js — and
    // applied whenever it changes by value, unless the user has already edited
    // this draft's license by hand.
    useEffect(() => {
        mountedRef.current = true;

        const applyDefaultLicense = (stored) => {
            if (defaultLicenseRef.current !== undefined && sameSettingValue(defaultLicenseRef.current, stored)) return;
            defaultLicenseRef.current = stored;
            if (licenseTouchedRef.current) return; // their edits win; next draft picks it up

            dispatch({
                type: actionTypes.SET_MULTIPLE,
                payload: {
                    licenseBase: PIXA_LICENSE_BASE,
                    licenseCustomization: resolveDefaultLicense(stored, PIXA_LICENSE_BASE),
                },
            });
        };

        // Synchronous first fill (standard terms while the cache is cold or
        // nothing is configured), then the live stream — subscribe() replays
        // the current bag at once when the cache is warm, and every later
        // write, the Settings dialog saving a default license included, lands
        // here.
        applyDefaultLicense(getCachedSettings().default_license);
        const unsubscribe = subscribeSettings((bag) => {
            if (mountedRef.current && bag) applyDefaultLicense(bag.default_license);
        });

        return () => {
            mountedRef.current = false;
            unsubscribe();
        };
    }, []);

    // Fetch trending tags for suggestions
    useEffect(() => {
        if (!api || !api.tags || !api.tags.getTrendingTags) return;
        (async () => {
            try {
                const result = await api.tags.getTrendingTags(null, 100);
                if (Array.isArray(result) && result.length > 0) {
                    const names = result
                        .map(t => (typeof t === 'string' ? t : t.name))
                        // A store build never suggests a mature tag, trending or not.
                        .filter(n => n && n.length > 0 && !(STORE_GATE && isMatureTag(n)));
                    if (names.length > 0) setTrendingTags(names);
                }
            } catch (e) {
                console.log('[NewPost] Failed to fetch trending tags:', e.message);
            }
        })();
    }, [api]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            safeRevokeURL(inputFileUrl);
            if (preloadTimeoutRef.current) clearTimeout(preloadTimeoutRef.current);
            if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
        };
    }, []);

    // Revoke previous URL when inputFileUrl changes
    useEffect(() => {
        if (previousInputUrlRef.current && previousInputUrlRef.current !== inputFileUrl) {
            safeRevokeURL(previousInputUrlRef.current);
        }
        previousInputUrlRef.current = inputFileUrl;
    }, [inputFileUrl]);

    // Loading progress animation
    useEffect(() => {
        if (loading && processStart > 0 && processFinish > 0) {
            const interval = setInterval(() => {
                if (mountedRef.current) {
                    setLoadingTick(prev => prev + 1);
                }
            }, 100);
            return () => clearInterval(interval);
        }
    }, [loading, processStart, processFinish]);

    // Keep refs in sync for the document-level drag handler (avoids stale closures)
    useEffect(() => { currentStepRef.current = currentStep; }, [currentStep]);
    useEffect(() => { inputFileRef.current = inputFile; }, [inputFile]);

    // ── NSFW model warmup ───────────────────────────────────────────────
    // Once the user commits an image and reaches the "Adjust" step, warm the
    // classifier (spawn worker, load model, prime the on-device verdict cache
    // from IndexedDB) in parallel with them adjusting size — so detection on
    // the final step is instant and won't flash a "no verdict yet" spinner for
    // images this device already judged. Best-effort, non-blocking, idempotent;
    // never pulls the heavy import unless the dialog is open and past step 0.
    useEffect(() => {
        if (!open || currentStep < 1) return;
        let cancelled = false;
        loadNsfwDetect().then((mod) => {
            if (cancelled || !mod) return;
            mod.configure({ filterEnabled: true }); // warmup is a no-op while off
            if (mod.warmup) mod.warmup();
        });
        return () => { cancelled = true; };
    }, [open, currentStep]);

    // Store build: the very first picture picked is checked (STORE_GATE), so
    // the model loads as soon as the dialog opens rather than at "Adjust".
    useEffect(() => {
        if (open && STORE_GATE) warmupStoreGate();
    }, [open]);

    // Reset per-post detection memory when the dialog closes. The guard refs
    // live outside the reducer and survive open/close, so without this a second
    // post in the same session could inherit the previous post's verdict/guard.
    useEffect(() => {
        if (open) return;
        nsfwDetectedKeyRef.current = null;
        nsfwUserOverrideRef.current = false;
        setNsfwAutoFlagged(false);
        setNsfwDetecting(false);
    }, [open]);

    // ── Auto-suggest the NSFW flag on the final ("Post") step ───────────
    // Classify the image being published and flip the switch ON if it's
    // detected as mature/sensitive. This ONLY ever enables the flag — it never
    // clears one the user (or detection) already set — and a manual toggle
    // always wins. Re-suggests when the underlying image changes (keyed by the
    // encoded-image hash); the detector's own cache makes repeat calls cheap.
    useEffect(() => {
        // A store build has no NSFW switch to suggest: its gate erases mature
        // pictures instead, and checks the published pixels on Publish.
        if (STORE_GATE) return;
        // Only on the final step, and only once we have something to publish.
        if (currentStep !== 2) return;
        if (!base64) return;

        let cancelled = false;

        (async () => {
            const key = nsfwImageKey(base64);

            // Image changed since we last looked → fresh suggestion: drop the
            // manual override so the new image gets auto-evaluated on its own
            // merits. (Same image re-entering step 2 keeps the user's choice.)
            if (nsfwDetectedKeyRef.current !== key) {
                nsfwDetectedKeyRef.current = key;
                nsfwUserOverrideRef.current = false;
                if (mountedRef.current) setNsfwAutoFlagged(false);
            }

            const mod = await loadNsfwDetect();
            if (cancelled || !mod) return;
            mod.configure({ filterEnabled: true }); // detector no-ops while off

            const applyVerdict = (verdict) => {
                if (cancelled || verdict !== true) return;
                if (nsfwUserOverrideRef.current) return; // user owns the value
                dispatch({ type: actionTypes.SET_FIELD, field: 'nsfw', value: true });
                if (mountedRef.current) setNsfwAutoFlagged(true);
            };

            // Fast path: a verdict for this image may already be cached on this
            // device (warmup primes it). Synchronous, no spinner, no recompute.
            const cached = mod.getCached(key);
            if (cached !== undefined) { applyVerdict(cached); return; }

            // Source pixels: prefer the picture in memory (the editor's
            // result when there is one, else the live preview); fall back to
            // decoding the encoded post body.
            const getImgData = async () => {
                const pixels = editedData || preview;
                if (pixels && pixels.data && pixels.width && pixels.height) return pixels;
                return decodeBase64ToImageData(base64);
            };

            if (mountedRef.current) setNsfwDetecting(true);
            let verdict = false;
            try {
                verdict = await mod.ensureNsfw({ id: key, getImgData, alreadyFlagged: false });
            } catch (e) {
                verdict = false; // fail-open: never block publishing on detection
            }
            if (mountedRef.current) setNsfwDetecting(false);
            applyVerdict(verdict);
        })();

        return () => { cancelled = true; };
    }, [currentStep, base64, preview, editedData]);

    // Document-level drag detection: detects when a file is being dragged into the
    // window, activates the Portal overlay to catch the drop, and toggles the dashed
    // border visual. Uses a counter to handle nested enter/leave from child elements.
    // dragover + drop preventDefault on document are REQUIRED in all browsers to stop
    // the browser from navigating to the dropped file.
    useEffect(() => {
        const onDocDragEnter = (e) => {
            e.preventDefault();
            const types = e.dataTransfer?.types;
            const hasFiles = types && (
                typeof types.includes === 'function'
                    ? types.includes('Files')
                    : Array.prototype.indexOf.call(types, 'Files') !== -1
            );
            if (!hasFiles) return;

            dragCounterRef.current++;
            if (dragCounterRef.current === 1 && currentStepRef.current === 0 && !inputFileRef.current) {
                setIsDraggingFile(true);
                dispatch({ type: actionTypes.SET_FIELD, field: 'dropzoneActive', value: true });
            }
        };

        const onDocDragLeave = (e) => {
            e.preventDefault();
            dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
            if (dragCounterRef.current === 0) {
                setIsDraggingFile(false);
                dispatch({ type: actionTypes.SET_FIELD, field: 'dropzoneActive', value: false });
            }
        };

        const onDocDragOver = (e) => {
            e.preventDefault();
            try { e.dataTransfer.dropEffect = 'copy'; } catch (_) {}
        };

        const onDocDrop = (e) => {
            e.preventDefault();
            dragCounterRef.current = 0;
            setIsDraggingFile(false);
            dispatch({ type: actionTypes.SET_FIELD, field: 'dropzoneActive', value: false });
        };

        document.addEventListener('dragenter', onDocDragEnter);
        document.addEventListener('dragleave', onDocDragLeave);
        document.addEventListener('dragover', onDocDragOver);
        document.addEventListener('drop', onDocDrop);

        return () => {
            document.removeEventListener('dragenter', onDocDragEnter);
            document.removeEventListener('dragleave', onDocDragLeave);
            document.removeEventListener('dragover', onDocDragOver);
            document.removeEventListener('drop', onDocDrop);
            dragCounterRef.current = 0;
        };
    }, []);

    // Clipboard paste on the first step: copy an image (a screenshot, a picture
    // copied from another app or web page, or an image file copied in the file
    // manager) and press Ctrl/Cmd+V anywhere in the dialog to use it as the
    // upload. Only image payloads are intercepted, so pasting text into the
    // description field keeps working. Mirrors the drop path: same guards
    // (step 0, nothing loaded yet) and the same processFileUpload entry point,
    // reached through the refs so the listener never goes stale. The listener
    // only exists while the dialog is open — this component stays mounted
    // between posts, so `open` is what scopes it.
    useEffect(() => {
        if (!open) return;

        const onDocPaste = (e) => {
            if (currentStepRef.current !== 0 || inputFileRef.current) return;
            if (pasteInFlightRef.current) return;

            const imageFile = extractClipboardImageFile(e);
            if (!imageFile || !processFileUploadRef.current) return;

            // It's an image for us: keep the browser from also pasting its
            // text/HTML alternative into a focused text field.
            e.preventDefault();

            // Show the "Convert picture" tab — the one with the upload zone,
            // its preview and the conversion progress — in case the user was
            // on the "Create image" tab when pasting.
            dispatch({ type: actionTypes.SET_FIELD, field: 'tabValue', value: 0 });

            pasteInFlightRef.current = true;
            (async () => {
                try {
                    await processFileUploadRef.current(imageFile);
                } catch (_) {
                    // processFileUpload reports its own errors (snackbar)
                } finally {
                    pasteInFlightRef.current = false;
                }
            })();
        };

        document.addEventListener('paste', onDocPaste);
        return () => {
            document.removeEventListener('paste', onDocPaste);
            pasteInFlightRef.current = false;
        };
    }, [open]);

    // Quantize source: the full-resolution ImageData the quantize dialog and
    // handlers operate on.
    //  - converter path: processorData.cachedBuffer (an ImageData — see
    //    continue_it in utils/pix2art/file2imgd)
    //  - detected-pixel-art path: the probe ImageData kept in `preview`.
    //    Quantization only ever writes `quantizedData` and never overwrites
    //    `preview`, so re-quantizing at new settings always restarts from the
    //    original (e.g. artwork that passed the probe but is enlarged 4x).
    const quantizeSource = processorData?.cachedBuffer
        || (preview instanceof ImageData ? preview : null);

    // Quantize preview effect
    useEffect(() => {
        if (!quantizePreviewCanvasRef.current || !quantizeSource || !quantizeDialogOpen) return;

        if (debounceTimeoutRef.current) {
            clearTimeout(debounceTimeoutRef.current);
        }

        debounceTimeoutRef.current = setTimeout(() => {
            if (!mountedRef.current) return;

            try {
                const quantized = quantizeImageData(
                    { width: quantizeSource.width, height: quantizeSource.height },
                    quantizeSource,
                    quantizeDownscale,
                    quantizeColors
                );

                const canvas = quantizePreviewCanvasRef.current;
                if (quantized && canvas?.getContext) {
                    canvas.width = quantized.width;
                    canvas.height = quantized.height;
                    const context = canvas.getContext('2d');
                    context.clearRect(0, 0, quantized.width, quantized.height);
                    context.putImageData(quantized, 0, 0);
                }
            } catch (e) {
                console.error('Error updating quantize preview:', e);
            }
        }, 300);
    }, [quantizeDownscale, quantizeColors, quantizeSource, quantizeDialogOpen]);

    // ========================================================================
    // CALLBACKS
    // ========================================================================

    // Handle canvas ready - encode to base64
    const handleCanvasReady = useCallback((imageData) => {
        if (!imageData) return;

        JSLoader(() => import("../utils/encodeImage")).then(({ encodeIMG }) => {
            if (mountedRef.current) {
                encodeIMG(imageData, "WEBP", true).then((b) => {
                    if (mountedRef.current) {
                        dispatch({ type: actionTypes.SET_FIELD, field: 'base64', value: b });
                    }
                });
            }
        });
    }, []);

    // ── Store builds: erase a picture the gate refused (STORE_GATE) ───────
    // Empties the zone and every result made from the picture — the same as
    // the remove button — drops anything still in flight for it, and says why.
    // Stable on purpose (no state in its closure) so the async paths below can
    // call it whenever their check lands; the zone's object URL is revoked by
    // the inputFileUrl effect.
    const eraseForStore = useCallback((outcome) => {
        uploadTokenRef.current++;
        probeTokenRef.current++;
        if (preloadTimeoutRef.current) clearTimeout(preloadTimeoutRef.current);
        if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
        dispatch({ type: actionTypes.RESET_UPLOAD, keepInput: false });
        notifyStoreGate(outcome);
    }, []);

    // Process file upload (extracted for reuse)
    //
    // Only places the picture in the upload zone, and reads what its file
    // declares about AI (step 1b). Nothing else happens until the user
    // clicks "Next" (see handleContinueWithUpload): that is where the
    // pixel-art probe runs and, when the picture is not pixel art already,
    // where the "Transform your picture with AI?" question is asked. In
    // between, the picture can be cropped through the edit button on the
    // zone or swapped through the remove button.
    const processFileUpload = useCallback(async (imageFile) => {
        if (!imageFile) return;

        // A newer pick (or paste / drop) supersedes this one: only the latest
        // may land in the zone, however the async steps below interleave.
        const token = ++uploadTokenRef.current;
        const isStale = () => !mountedRef.current || token !== uploadTokenRef.current;

        let url = null;
        try {
            // 1. Copy the bytes into memory right away (see materializeFile):
            //    a cloud-backed / still-downloading Android file fails HERE,
            //    with a clear message, instead of later in the probe.
            const local = await materializeFile(imageFile);
            if (isStale()) return;

            // 1b. Whether the file declares AI (IPTC / C2PA digital source
            //     type, Stable Diffusion settings), read from the bytes as
            //     picked: the HEIC conversion below and a later crop both
            //     re-encode the picture and drop its metadata. Runs alongside
            //     the steps below, never rejects, and only turns the Post
            //     step's "Original content" switch off until the author says
            //     otherwise (utils/ai_provenance.js).
            const aiDeclared = fileDeclaresAi(local);

            // 2. HEIC (iPhone) uploads are converted once here, so the preview
            //    <img>, the editor, the probe and the AI/pipeline paths (which
            //    get `upload` via inputFile) all see a file the browser can
            //    decode. Anything else passes through untouched.
            const upload = await normalizeUpload(local);
            if (isStale()) return;

            // 3. The picture must actually decode before it goes in the zone —
            //    never show a blank "loaded" zone the wizard can't continue from.
            url = URL.createObjectURL(upload);
            const decoded = await withTimeout(verifyDecodable(url), UPLOAD_DECODE_TIMEOUT_MS, "Image decode");
            if (isStale()) { safeRevokeURL(url); return; }

            // 4. Store build: check it before it is ever shown (STORE_GATE).
            //    Refused → it never reaches the zone, and the snackbar says why.
            if (STORE_GATE) {
                dispatch({ type: actionTypes.SET_FIELD, field: 'message', value: UPLOAD_MESSAGE_CHECKING });
                const outcome = await screenPicture(upload, decoded);
                if (isStale()) { safeRevokeURL(url); return; }
                dispatch({ type: actionTypes.SET_FIELD, field: 'message', value: UPLOAD_MESSAGE_DEFAULT });
                if (outcome !== SCREEN.OK) {
                    safeRevokeURL(url);
                    url = null;
                    notifyStoreGate(outcome);
                    return;
                }
            }

            dispatch({
                type: actionTypes.SET_MULTIPLE,
                payload: {
                    inputFileUrl: url,
                    inputFile: upload,
                    uploadOriginal: upload,
                    editParams: null,
                    // A new picture: its disclosure starts afresh.
                    ocChoice: null,
                    aiDeclaredByFile: false,
                    aiUsed: "",
                    aiUsedPrefill: ""
                }
            });

            if (await aiDeclared && !isStale()) {
                dispatch({ type: actionTypes.SET_FIELD, field: 'aiDeclaredByFile', value: true });
            }
        } catch (error) {
            safeRevokeURL(url);
            if (isStale()) return;
            console.error('Error processing file:', error, {
                name: imageFile?.name, type: imageFile?.type, size: imageFile?.size
            });
            const unreadable = error?.message === "EMPTY_FILE" || error?.name === "NotReadableError";
            actions.trigger_snackbar(unreadable
                ? t("components.new_post.this_picture_couldn_t_be_read_from_your_phone")
                : t("components.new_post.this_picture_can_t_be_opened_on_this_device"));
            dispatch({
                type: actionTypes.SET_FIELD,
                field: 'message',
                value: UPLOAD_MESSAGE_DEFAULT
            });
        }
    }, []);

    // Safety net: the zone's <img> still failed to render a picture that
    // decoded at pick time (e.g. memory pressure on a phone). Empty the zone
    // rather than leave a blank "loaded" state the user can't continue from.
    const handlePreviewImageError = useCallback(() => {
        uploadTokenRef.current++;
        dispatch({ type: actionTypes.RESET_UPLOAD, keepInput: false });
        actions.trigger_snackbar(t("components.new_post.this_picture_can_t_be_displayed_on_this_device"));
    }, []);

    // "Next" on the Create step with a picked picture: probe it, then either
    // jump straight to Adjust (already pixel art — the file only needs
    // re-encoding) or ask the AI question. Runs on `inputFile`, i.e. on the
    // cropped copy when the user edited the picture.
    const handleContinueWithUpload = useCallback(async () => {
        if (!inputFile) return;

        dispatch({ type: actionTypes.SET_FIELD, field: 'isProbing', value: true });

        const token = ++probeTokenRef.current;
        const isStale = () => !mountedRef.current || token !== probeTokenRef.current;

        try {
            const pixelartImagedata = await withTimeout(
                isArtworkPixelart(inputFile, 512, 512, 160),
                PROBE_TIMEOUT_MS,
                "Pixel-art probe"
            );
            if (isStale()) return;

            if (pixelartImagedata instanceof ImageData) {
                // Store build: the probe's pixels are what Adjust would show.
                if (STORE_GATE) {
                    const outcome = await screenPicture(pixelartImagedata);
                    if (isStale()) return;
                    if (outcome !== SCREEN.OK) { eraseForStore(outcome); return; }
                }
                dispatch({
                    type: actionTypes.SET_PREVIEW_DATA,
                    preview: pixelartImagedata,
                    sizeName: "default",
                    processorData: null,
                    availableSizes: ["default"],
                    // Taken as is: no AI step ran in the app.
                    aiProcess: NO_AI,
                });
                dispatch({
                    type: actionTypes.SET_FIELD,
                    field: 'message',
                    value: tk("components.new_post.the_image_appears_to_be_already_optimized")
                });
                // Encode base64 directly from the ImageData we already have.
                // Don't rely on the CanvasPreview's onCanvasReady effect — with
                // availableSizes=["default"] the user has no way to force a
                // re-render, so if the canvas effect misses the initial mount
                // (e.g. because the canvas ref isn't attached yet), base64 stays
                // empty and publish fails with the misleading "Missing Posting
                // Authority" error the empty-body case produces.
                handleCanvasReady(pixelartImagedata);
            } else {
                dispatch({ type: actionTypes.SET_FIELD, field: 'useAiOpen', value: true });
            }
        } catch (error) {
            // The probe is only a shortcut ("is this already pixel art?").
            // A failure or timeout there — typically a large phone photo the
            // probe can't sample — must not dead-end the wizard on step 1:
            // treat the picture as a regular one and ask the AI question. If
            // the conversion itself then fails, processImage reports it and
            // returns to this step with the picture kept.
            console.warn('Pixel-art probe failed, continuing as a regular picture:', error);
            if (!isStale()) {
                dispatch({ type: actionTypes.SET_FIELD, field: 'useAiOpen', value: true });
            }
        } finally {
            if (!isStale()) {
                dispatch({ type: actionTypes.SET_FIELD, field: 'isProbing', value: false });
            }
        }
    }, [inputFile, handleCanvasReady, eraseForStore]);

    // ── Picture editor (crop / rotate / flip) ──────────────────────────
    // Opened from the edit button on the picked picture. The editor always
    // works on the ORIGINAL upload with the last edit pre-applied, so
    // reopening it shows the previous frame and "Reset" restores the
    // untouched picture.
    const handleOpenImageEditor = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'editorOpen', value: true });
    }, []);

    const handleCloseImageEditor = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'editorOpen', value: false });
    }, []);

    const handleImageEditorComplete = useCallback((file, edit) => {
        if (!file) {
            dispatch({ type: actionTypes.SET_FIELD, field: 'editorOpen', value: false });
            return;
        }
        const apply = () => {
            // The previous object URL is revoked by the inputFileUrl effect.
            const url = URL.createObjectURL(file);
            dispatch({
                type: actionTypes.SET_MULTIPLE,
                payload: {
                    inputFile: file,
                    inputFileUrl: url,
                    editParams: edit || null,
                    editorOpen: false,
                    // Keep the pipeline's own framing in step with the crop; an
                    // identity edit (file = the original) leaves it untouched.
                    ...(edit ? { aspectRatio: closestPipelineAspectRatio(edit.width, edit.height) } : {})
                }
            });
        };
        if (!STORE_GATE) { apply(); return; }

        // Store build: a crop is a new picture (it can single out what the
        // whole one didn't show), so it is checked before it replaces the one
        // in the zone. The zone keeps the checked picture meanwhile.
        dispatch({ type: actionTypes.SET_FIELD, field: 'editorOpen', value: false });
        const token = uploadTokenRef.current;
        screenPicture(file)
            .then((outcome) => {
                if (!mountedRef.current || token !== uploadTokenRef.current) return;
                if (outcome === SCREEN.OK) apply();
                else eraseForStore(outcome);
            });
    }, [eraseForStore]);

    // Keep processFileUpload ref in sync for the overlay handler
    useEffect(() => { processFileUploadRef.current = processFileUpload; }, [processFileUpload]);

    // Handle drop on the Portal overlay
    const handleOverlayDrop = useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        dragCounterRef.current = 0;
        setIsDraggingFile(false);
        dispatch({ type: actionTypes.SET_FIELD, field: 'dropzoneActive', value: false });

        const imageFile = extractImageFile(e);
        if (imageFile && processFileUploadRef.current) {
            processFileUploadRef.current(imageFile);
        }
    }, []);

    // Handle file input change
    const handleFileUpload = useCallback(async (event) => {
        // Prevent default immediately
        event.preventDefault();
        event.stopPropagation();

        const imageFile = extractImageFile(event);
        if (imageFile) {
            await processFileUpload(imageFile);
        }

        // Reset input value to allow re-uploading same file
        if (event.target) {
            event.target.value = '';
        }
    }, [processFileUpload]);

    // Process image with or without AI
    // style: one of AI_STYLES[].value ("retroart" | "lucasart" | "vga" |
    // "homm") — selects the AI LoRA. turbo: the AI dialog's Turbo checkbox
    // (one 768 px tile, ~4x faster). Both fall back to their defaults when
    // omitted (the text-to-image tab, or the user declined AI — the pipeline
    // then ignores them).
    const processImage = useCallback(async (useAi, style = DEFAULT_AI_STYLE, turbo = false) => {
        if (!mountedRef.current) return;

        // Store build: the description is the model's prompt (and the whole
        // request on "Create image"). One that plainly asks for mature content
        // is refused here, before anything is sent (STORE_GATE).
        if (STORE_GATE && useAi && isMaturePrompt(description)) {
            dispatch({ type: actionTypes.SET_FIELD, field: 'isGenerating', value: false });
            notifyStoreGate(SCREEN.PROMPT);
            return;
        }

        try {
            dispatch({ type: actionTypes.SET_FIELD, field: 'isGenerating', value: true });

            const result = await processImageFile(
                {description: description.length ? description : undefined, file: inputFile ? inputFile : undefined},
                2560,
                2560,
                undefined,
                (msg) => {
                    if (mountedRef.current) {
                        dispatch({ type: actionTypes.SET_FIELD, field: 'message', value: msg });
                    }
                },
                (name, start, finish) => {
                    if (mountedRef.current) {
                        dispatch({ type: actionTypes.SET_PROCESS, name, start, finish });
                    }
                },
                useAi,
                aspectRatio,
                // The sliders' positions as shown (−50 … +50, 0 = default).
                transformationPercent,
                fidelityPercent,
                style,
                turbo
            );

            if (!mountedRef.current) return;

            // Generate initial preview
            let initialPreview = null;
            try {
                initialPreview = result.generatePreview(preferredSize);
            } catch (e) {
                console.error('Error generating initial preview:', e);
                // Try first available size
                if (result.availableSizes?.length > 0) {
                    initialPreview = result.generatePreview(result.availableSizes[0]);
                }
            }

            // Store build: the conversion / AI result is checked before it is
            // shown. The other sizes are the same picture, and Publish checks
            // the exact pixels posted.
            if (initialPreview && STORE_GATE) {
                const outcome = await screenPicture(initialPreview);
                if (!mountedRef.current) return;
                if (outcome !== SCREEN.OK) {
                    try { if (result.disposePrepared) result.disposePrepared(); } catch (_) { /* best effort */ }
                    eraseForStore(outcome);
                    return;
                }
            }

            if (initialPreview) {
                dispatch({
                    type: actionTypes.SET_PREVIEW_DATA,
                    preview: initialPreview,
                    sizeName: preferredSize,
                    processorData: result,
                    availableSizes: result.availableSizes || [],
                    title: result.prompt || "",
                    // What the pipeline actually ran — generation, a
                    // transformation with the style's model, or no AI —
                    // which is not always what was asked: "Create image"
                    // with a picture in the zone transforms that picture.
                    aiProcess: result.ai || NO_AI
                });

                // Encode base64 directly rather than relying on the
                // CanvasPreview's onCanvasReady effect. The effect *does* fire
                // on first mount in the normal case, but timing varies: if the
                // user never changes size, the only chance to encode is the
                // initial mount, and any race between canvas ref attachment
                // and the reducer dispatch can leave base64 empty. Calling
                // handleCanvasReady here guarantees encoding starts the moment
                // we have ImageData, independent of the child's render cycle.
                handleCanvasReady(initialPreview);

                // Start preloading other sizes
                startPreloading(result, result.availableSizes, preferredSize);
            } else {
                // No preview generated - this is an error condition
                throw new Error('Failed to generate preview');
            }
        } catch (error) {
            console.error('Error processing image:', error);
            if (mountedRef.current) {
                // Trigger snackbar with error message
                actions.trigger_snackbar(t("components.new_post.please_try_again_later"));

                // Reset to step 0 and clear generation state. The picked
                // picture stays in the zone: "Next" retries the conversion
                // and the remove button swaps it for another one.
                dispatch({
                    type: actionTypes.SET_MULTIPLE,
                    payload: {
                        isGenerating: false,
                        currentStep: 0,
                        message: UPLOAD_MESSAGE_DEFAULT,
                        processName: "Click to upload",
                        processStart: 0,
                        processFinish: 0,
                        preview: null,
                        previewCache: {},
                        processorData: null,
                        availableSizes: []
                    }
                });
            }
        }
    }, [description, inputFile, preferredSize, aspectRatio, transformationPercent, fidelityPercent, handleCanvasReady, eraseForStore]);

    // Start preloading other sizes
    const startPreloading = useCallback((processor, sizes, currentSize) => {
        if (!processor || preloading) return;

        if (preloadTimeoutRef.current) {
            clearTimeout(preloadTimeoutRef.current);
        }

        preloadTimeoutRef.current = setTimeout(async () => {
            if (!mountedRef.current) return;

            dispatch({ type: actionTypes.SET_FIELD, field: 'preloading', value: true });

            for (let i = 0; i < sizes.length; i++) {
                const sizeName = sizes[i];

                if (sizeName === currentSize) continue;

                try {
                    const imageData = processor.generatePreview(sizeName);
                    if(i + 1 === sizes.length){
                        processor.disposePrepared();
                    }
                    if (mountedRef.current) {
                        dispatch({
                            type: actionTypes.CACHE_PREVIEW,
                            sizeName,
                            preview: imageData,
                            setAsCurrent: false
                        });
                        dispatch({
                            type: actionTypes.SET_FIELD,
                            field: 'preloadProgress',
                            value: ((i + 1) / sizes.length) * 100
                        });
                    }
                    await new Promise(resolve => setTimeout(resolve, 50));
                } catch (e) {
                    console.error('Error preloading size:', sizeName, e);
                }
            }

            if (mountedRef.current) {
                dispatch({
                    type: actionTypes.SET_MULTIPLE,
                    payload: {
                        preloading: false,
                        preloadProgress: 100
                    }
                });
            }
        }, 500);
    }, [preloading]);

    // Reset all state
    const resetProps = useCallback(() => {
        safeRevokeURL(inputFileUrl);
        // Drop any upload / probe still in flight for the old draft.
        uploadTokenRef.current++;
        probeTokenRef.current++;

        if (preloadTimeoutRef.current) clearTimeout(preloadTimeoutRef.current);
        if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);

        // A fresh draft starts from the default license configured in Settings
        // (standard terms when none is set). Read live from the settings cache
        // so a default saved while this dialog was open — and held back because
        // the user had edited the license by hand — applies now.
        licenseTouchedRef.current = false;
        const base = licenseBase || PIXA_LICENSE_BASE;
        dispatch({
            type: actionTypes.RESET,
            licenseBase: base,
            defaultCustomization: resolveDefaultLicense(getCachedSettings().default_license, base)
        });
    }, [inputFileUrl, licenseBase]);

    // Reset upload state only. `keepInput` leaves the picked picture (and its
    // edit) in the zone — "Back" from Adjust; without it the zone is emptied
    // — the remove button on the picture.
    const resetUploadState = useCallback((keepInput = false) => {
        if (!keepInput) {
            safeRevokeURL(inputFileUrl);
            uploadTokenRef.current++;
        }
        probeTokenRef.current++;

        if (preloadTimeoutRef.current) clearTimeout(preloadTimeoutRef.current);
        if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);

        dispatch({ type: actionTypes.RESET_UPLOAD, keepInput: !!keepInput });
    }, [inputFileUrl]);

    // Remove button on the picked picture: empty the zone for another one.
    const handleRemoveUpload = useCallback(() => {
        resetUploadState(false);
    }, [resetUploadState]);

    // Handle close AI dialog: the two buttons answer the question and start
    // the conversion; the backdrop / Escape (handleCancelUseAi) only dismiss
    // it, leaving the picture in the zone for the user to come back to.
    const handleCloseUseAi = useCallback((useAi, style, turbo) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'useAiOpen', value: false });
        processImage(useAi, style, turbo);
    }, [processImage]);

    const handleCancelUseAi = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'useAiOpen', value: false });
    }, []);

    // Handle AI style radio change (AI dialog)
    const handleAiStyleChange = useCallback((event) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'aiStyle', value: event.target.value });
    }, []);

    // Handle Turbo checkbox change (AI dialog)
    const handleAiTurboChange = useCallback((event) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'aiTurbo', value: event.target.checked });
    }, []);

    // "Original content" switch (Post step). The author's choice wins over
    // what the file declared, either way.
    const handleOcChange = useCallback((event) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'ocChoice', value: event.target.checked });
    }, []);

    // Handle size change
    const handleSizeChange = useCallback((event) => {
        const newSize = event.target.value;
        dispatch({ type: actionTypes.SET_FIELD, field: 'preferredSize', value: newSize });

        // Check cache first
        if (previewCache[newSize]) {
            dispatch({
                type: actionTypes.CACHE_PREVIEW,
                sizeName: newSize,
                preview: previewCache[newSize],
                setAsCurrent: true
            });
            return;
        }

        // Generate new preview
        if (processorData?.generatePreview) {
            try {
                const imageData = processorData.generatePreview(newSize);
                dispatch({
                    type: actionTypes.CACHE_PREVIEW,
                    sizeName: newSize,
                    preview: imageData,
                    setAsCurrent: true
                });
            } catch (e) {
                console.error('Error generating preview:', e);
            }
        }
    }, [previewCache, processorData]);

    // Field change handlers with validation
    const handleTitleChange = useCallback((e) => {
        const value = e.target.value;
        dispatch({ type: actionTypes.SET_FIELD, field: 'title', value });

        // Validate on change if already touched
        if (touched.title) {
            const validation = validateTitle(value);
            if (!validation.valid) {
                dispatch({ type: actionTypes.SET_VALIDATION_ERROR, field: 'title', error: validation.error });
            } else {
                dispatch({ type: actionTypes.CLEAR_VALIDATION_ERROR, field: 'title' });
            }
        }
    }, [touched.title]);

    const handleDescriptionChange = useCallback((e) => {
        const value = e.target.value;
        dispatch({ type: actionTypes.SET_FIELD, field: 'description', value });

        // Validate on change if already touched
        if (touched.description) {
            const validation = validateDescription(value);
            if (!validation.valid) {
                dispatch({ type: actionTypes.SET_VALIDATION_ERROR, field: 'description', error: validation.error });
            } else {
                dispatch({ type: actionTypes.CLEAR_VALIDATION_ERROR, field: 'description' });
            }
        }
    }, [touched.description]);

    const handleTagsChange = useCallback((newTags) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'tags', value: newTags });

        // Validate on change if already touched
        if (touched.tags) {
            const validation = validateTags(newTags);
            if (!validation.valid) {
                dispatch({ type: actionTypes.SET_VALIDATION_ERROR, field: 'tags', error: validation.error });
            } else {
                dispatch({ type: actionTypes.CLEAR_VALIDATION_ERROR, field: 'tags' });
            }
        }
    }, [touched.tags]);

    const handleAiUsedChange = useCallback((e) => {
        const value = e.target.value;
        dispatch({ type: actionTypes.SET_FIELD, field: 'aiUsed', value });

        // Validate on change if already touched
        if (touched.ai) {
            const validation = validateAiUsed(value, aiRequired);
            if (!validation.valid) {
                dispatch({ type: actionTypes.SET_VALIDATION_ERROR, field: 'ai', error: validation.error });
            } else {
                dispatch({ type: actionTypes.CLEAR_VALIDATION_ERROR, field: 'ai' });
            }
        }
    }, [touched.ai, aiRequired]);

    const handleNsfwChange = useCallback((e) => {
        // A manual toggle is authoritative: stop auto-detection from
        // overriding the user's choice for the current image, and clear the
        // "auto-flagged" hint since the value is now user-owned.
        nsfwUserOverrideRef.current = true;
        setNsfwAutoFlagged(false);
        dispatch({ type: actionTypes.SET_FIELD, field: 'nsfw', value: e.target.checked });
    }, []);

    const handleFieldBlur = useCallback((field) => {
        dispatch({ type: actionTypes.SET_TOUCHED, field });

        // Validate on blur
        let validation;
        switch (field) {
            case 'title':
                validation = validateTitle(title);
                break;
            case 'description':
                validation = validateDescription(description);
                break;
            case 'tags':
                validation = validateTags(tags);
                break;
            case 'ai':
                validation = validateAiUsed(aiUsed, aiRequired);
                break;
            default:
                return;
        }

        if (!validation.valid) {
            dispatch({ type: actionTypes.SET_VALIDATION_ERROR, field, error: validation.error });
        } else {
            dispatch({ type: actionTypes.CLEAR_VALIDATION_ERROR, field });
        }
    }, [title, description, tags, aiUsed, aiRequired]);

    const handleTabChange = useCallback((e, value) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'tabValue', value });
    }, []);

    const handleAspectRatioChange = useCallback((ratio) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'aspectRatio', value: ratio });
    }, []);

    const handleTransformationChange = useCallback((value) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'transformationPercent', value });
    }, []);

    const handleFidelityChange = useCallback((value) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'fidelityPercent', value });
    }, []);

    const toggleComparison = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'showingOriginal', value: !showingOriginal });
    }, [showingOriginal]);

    // Download artwork
    const downloadArtwork = useCallback(() => {
        const dataToDownload = editedData || quantizedData || preview;
        if (!dataToDownload) return;

        JSLoader(() => import("../utils/encodeImage")).then(({ encodeIMG }) => {
            encodeIMG(dataToDownload, "PNG", true).then((b) => {
                const a = document.createElement("a");
                a.download = `Pixagram.png`;
                a.href = b;
                a.click();
                a.remove();
            });
        });
    }, [editedData, quantizedData, preview]);

    // ── Pixel editor ("Open editor" under the preview) ──────────────────
    // It opens on the picture as shown — the editor's last result, the
    // quantized picture or the chosen size — and with the layers of the last
    // edit when there is one. Done brings the picture back here; the canvas
    // re-renders and re-encodes the post body from it.
    const handleOpenPixelEditor = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'pixelEditorOpen', value: true });
    }, []);

    const handleClosePixelEditor = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'pixelEditorOpen', value: false });
    }, []);

    const handleSavePixelEditor = useCallback(({ imageData, project }) => {
        dispatch({
            type: actionTypes.SET_MULTIPLE,
            payload: {
                editedData: imageData,
                editedProject: project,
                pixelEditorOpen: false,
                showingOriginal: false
            }
        });
        dispatch({ type: actionTypes.INCREMENT_CANVAS_KEY });
    }, []);

    const handleResetEdits = useCallback(() => {
        dispatch({
            type: actionTypes.SET_MULTIPLE,
            payload: { editedData: null, editedProject: null }
        });
        dispatch({ type: actionTypes.INCREMENT_CANVAS_KEY });
    }, []);

    // Close the dialog: the "Close" button, a click on the backdrop and
    // Escape all land here. "Are you sure?" only guards an image — with one
    // in the dialog it asks first (its "Close" runs handleCloseConfirmOk);
    // with none there is nothing to lose, so the dialog closes right away.
    const handleRequestClose = useCallback(() => {
        if (hasImage) {
            dispatch({ type: actionTypes.SET_FIELD, field: 'closeConfirmOpen', value: true });
            return;
        }
        resetProps();
        onClose();
    }, [hasImage, resetProps, onClose]);

    // Handle back/cancel
    const handleBackOrCancel = useCallback((force = false) => {
        if (currentStep === 0) {
            if (force) {
                resetProps();
                onClose();
            } else {
                handleRequestClose();
            }
        } else if (currentStep === 1) {
            // Going back from Adjust: drop the conversion result but keep the
            // picked picture in the zone, so the user can crop it or answer
            // the AI question differently without re-uploading.
            resetUploadState(true);
        } else {
            // Going back from step 2 to step 1 - use GO_TO_STEP to trigger canvas re-render
            dispatch({ type: actionTypes.GO_TO_STEP, step: currentStep - 1 });
        }
    }, [currentStep, resetProps, resetUploadState, onClose, handleRequestClose]);

    // Publish the post. There is no confirmation step — clicking "Publish"
    // goes straight to broadcasting (the button shows a spinner while it's in
    // flight). On success the NewPost dialog closes and the full-screen logo
    // loader takes over until the feed refreshes.
    const handlePublishClick = useCallback(async () => {
        // Validate everything first; surface inline errors and bail if invalid.
        const validation = validateAllFields(title, description, tags, aiUsed, aiRequired);
        if (!validation.valid) {
            dispatch({ type: actionTypes.VALIDATE_ALL, errors: validation.errors });
            return;
        }

        dispatch({ type: actionTypes.SET_FIELD, field: 'isPublishing', value: true });

        try {
            // These messages reach the user through the snackbar in the catch
            // below (nothing compares them), so they are translated here.
            if (!api || !api.broadcast) {
                throw new Error(t("components.new_post.api_not_available"));
            }

            // Guard against empty body. A zero-length comment body is
            // rejected by the chain during signature verification, not during
            // content validation — the rejection surfaces as "Missing Posting
            // Authority" rather than "body required", which is actively
            // misleading. We check here to fail fast with a clear message.
            if (!base64 || base64.length === 0) {
                throw new Error(t("components.new_post.image_not_ready_yet_please_wait_a_moment_and"));
            }

            // Store build: last check, on the exact pixels being posted (the
            // quantized picture is never checked on its own). Mature → erased;
            // not checkable → not published, the draft stays for a retry.
            if (STORE_GATE) {
                const pixels = editedData || quantizedData || preview || await decodeBase64ToImageData(base64);
                const outcome = await screenPicture(pixels);
                if (!mountedRef.current) return;
                if (outcome !== SCREEN.OK) {
                    dispatch({ type: actionTypes.SET_FIELD, field: 'isPublishing', value: false });
                    if (outcome === SCREEN.MATURE) eraseForStore(outcome);
                    else notifyStoreGate(outcome);
                    return;
                }
            }

            const permlink = generatePermlink(title);
            const parentPermlink = tags[0]; // First tag as parent permlink (category)

            // Build JSON metadata — description lives here, not in the body.
            // Every field under `license` is guaranteed to be defined: a
            // null-valued or missing nested key here caused the comment-op
            // signature to diverge from the bytes the chain reconstructs,
            // surfacing as "Missing Posting Authority" on publish.
            const licensePayload = {
                type: 'PIXA_LICENSE',
                version: licenseCustomization?.version || '1.0',
                rightsConfiguration: licenseCustomization?.rightsConfiguration || { holderRights: {}, visitorRights: {} },
                royaltyPercentage: licenseCustomization?.royaltyPercentage ?? 0,
                governingLaw: licenseCustomization?.governingLaw || { jurisdiction: '' },
                isCustomized: !!licenseCustomization?.isCustomized,
            };

            const jsonMetadata = {
                app: 'pixagram/3.0.2',
                format: 'image',
                tags: tags,
                image: [],
                description: (description || '').trim(),
                nsfw: !!nsfw,
                // AI disclosure (utils/ai_provenance.js), both always
                // written. oc: original content, the author's own real
                // picture before any style transformation. ai: which AI made
                // or transformed it, in the author's words; "" when none.
                oc: !!oc,
                ai: (aiUsed || '').trim(),
                license: licensePayload,
            };

            // Get active account from session
            const activeAccount = await api.sessionManager?.getActiveAccount();
            if (!activeAccount) {
                throw new Error(t("components.new_post.no_active_account_please_log_in_first"));
            }
            // Broadcast the comment/post
            await api.broadcast.comment({
                parentAuthor: '',
                parentPermlink: parentPermlink,
                author: activeAccount,
                permlink: permlink,
                title: title,
                body: base64,
                jsonMetadata: jsonMetadata
            });

            // Success. Index starts the artwork's share image right away (its
            // "Share your creation" dialog follows the publish animation),
            // then the full-screen logo loader takes over and this dialog
            // closes underneath it. The loader ends on its own — no reload.
            try {
                const pixels = editedData || quantizedData || preview;
                dispatcher.dispatch({
                    type: "ARTWORK_PUBLISHED",
                    data: {
                        author: activeAccount,
                        permlink,
                        category: parentPermlink,
                        tags,
                        title,
                        // The pixels just encoded into the post — nothing to
                        // decode — or, failing them, the post's image itself.
                        image: pixels || base64,
                        width: pixels ? pixels.width : 0,
                        height: pixels ? pixels.height : 0,
                        created: Date.now(),
                    },
                });
            } catch (shareError) {
                // The post is out: nothing past this point may report it failed.
                console.warn("Share dialog not started:", shareError);
            }
            actions.trigger_publish_loader();
            resetProps();
            onClose();

        } catch (error) {
            console.error('Error publishing post:', error);
            dispatch({ type: actionTypes.SET_FIELD, field: 'isPublishing', value: false });
            actions.trigger_snackbar(errorText(error, t("components.new_post.failed_to_publish_post_please_try_again")), "error");
        }
    }, [api, title, description, tags, nsfw, oc, aiUsed, aiRequired, base64, preview, quantizedData, editedData, licenseCustomization, resetProps, onClose, eraseForStore]);

    // Handle next/finish
    const handleNextOrFinish = useCallback(() => {
        if (currentStep === 0 && tabValue === 1) {
            // Generate from description
            if (!description.trim()) return;
            // Store build: refuse a description that plainly asks for mature
            // content before the loader even starts (processImage checks too).
            if (STORE_GATE && isMaturePrompt(description)) {
                notifyStoreGate(SCREEN.PROMPT);
                return;
            }
            dispatch({ type: actionTypes.SET_FIELD, field: 'isGenerating', value: true });
            processImage(true);
        } else if (currentStep === 0) {
            // Convert picture: probe the picked picture, then Adjust or the
            // AI question (nothing happens without a picture in the zone)
            if (!inputFile || isProbing) return;
            handleContinueWithUpload();
        } else if (currentStep === 2) {
            // Final step: publish immediately (no confirmation dialog)
            handlePublishClick();
        } else {
            dispatch({ type: actionTypes.SET_FIELD, field: 'currentStep', value: currentStep + 1 });
        }
    }, [currentStep, tabValue, description, inputFile, isProbing, processImage, handleContinueWithUpload, handlePublishClick]);

    // Handle apply quantize
    const handleApplyQuantize = useCallback(() => {
        if (!quantizeSource) return;

        try {
            const quantized = quantizeImageData(
                { width: quantizeSource.width, height: quantizeSource.height },
                quantizeSource,
                quantizeDownscale,
                quantizeColors
            );

            dispatch({
                type: actionTypes.SET_MULTIPLE,
                payload: {
                    quantizedData: quantized,
                    quantizeDialogOpen: !quantizeDialogOpen
                }
            });
            dispatch({ type: actionTypes.INCREMENT_CANVAS_KEY });
        } catch (e) {
            console.error('Error applying quantization:', e);
        }
    }, [quantizeSource, quantizeDownscale, quantizeColors, quantizeDialogOpen]);

    // Handle apply quantize from dialog
    const handleApplyQuantizeFromDialog = useCallback(() => {
        if (!quantizeSource) return;

        try {
            const quantized = quantizeImageData(
                { width: quantizeSource.width, height: quantizeSource.height },
                quantizeSource,
                quantizeDownscale,
                quantizeColors
            );

            dispatch({
                type: actionTypes.SET_MULTIPLE,
                payload: {
                    quantizedData: quantized,
                    quantizeDialogOpen: false
                }
            });
            dispatch({ type: actionTypes.INCREMENT_CANVAS_KEY });
        } catch (e) {
            console.error('Error applying quantization:', e);
        }
    }, [quantizeSource, quantizeDownscale, quantizeColors]);

    // Handle cancel quantize
    const handleCancelQuantize = useCallback(() => {
        dispatch({
            type: actionTypes.SET_MULTIPLE,
            payload: {
                quantizedData: null,
                quantizeDialogOpen: false,
                quantizeDownscale: 4,
                quantizeColors: 64
            }
        });

        // Reload current size
        if (previewCache[preferredSize]) {
            dispatch({
                type: actionTypes.CACHE_PREVIEW,
                sizeName: preferredSize,
                preview: previewCache[preferredSize],
                setAsCurrent: true
            });
        }
    }, [preferredSize, previewCache]);

    // License handlers
    const handleOpenLicense = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'licenseCustomizationOpen', value: true });
    }, []);

    const handleCloseLicense = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'licenseCustomizationOpen', value: false });
    }, []);

    const handleSaveLicense = useCallback((customization) => {
        // This draft's terms are the user's own now: a default license saved
        // in Settings from here on waits for the next draft (see resetProps).
        licenseTouchedRef.current = true;
        dispatch({
            type: actionTypes.SET_MULTIPLE,
            payload: {
                licenseCustomization: customization,
                licenseCustomizationOpen: false
            }
        });
    }, []);

    // Quantize slider handlers
    const handleQuantizeDownscaleChange = useCallback((e, value) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'quantizeDownscale', value });
    }, []);

    const handleQuantizeColorsChange = useCallback((e, value) => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'quantizeColors', value });
    }, []);

    // Close confirm handlers
    const handleCloseConfirmCancel = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'closeConfirmOpen', value: false });
    }, []);

    const handleCloseConfirmOk = useCallback(() => {
        dispatch({ type: actionTypes.SET_FIELD, field: 'closeConfirmOpen', value: false });
        resetProps();
        onClose();
    }, [resetProps, onClose]);

    // ========================================================================
    // RENDER
    // ========================================================================

    // Footer step label: one key per step, with the step number and the
    // total as variables (upper-cased by the footer's CSS).
    const totalStep = 3;
    const stepLabel = currentStep === 0
        ? t("components.new_post.create_step", { step: 1, total: totalStep })
        : currentStep === 1
            ? t("components.new_post.adjust_step", { step: 2, total: totalStep })
            : t("components.new_post.post_step", { step: 3, total: totalStep });

    // Render step content
    let view = null;

    switch (currentStep) {
        case 0:
            view = (
                <React.Fragment>
                    <Tabs
                        className={classes.cardTabs}
                        value={tabValue}
                        variant="fullWidth"
                        indicatorColor="primary"
                        textColor="primary"
                        onChange={handleTabChange}
                        disabled={isGenerating}
                    >
                        <Tab icon={<ImageIcon />} label={t("components.new_post.convert_picture")} />
                        <Tab icon={<DescriptionIcon />} label={t("components.new_post.create_image")} />
                    </Tabs>
                    {tabValue === 1 ? (
                        <div style={{ width: "100%" }}>
                            <AspectRatioSelector
                                classes={classes}
                                aspectRatio={aspectRatio}
                                onAspectRatioChange={handleAspectRatioChange}
                                disabled={isGenerating}
                            />
                            <Fade in timeout={900}>
                                <TextField
                                    className={classes.descriptionField}
                                    label={t("words.description")}
                                    multiline
                                    minRows={16}
                                    value={description}
                                    onChange={handleDescriptionChange}
                                    variant="outlined"
                                    fullWidth
                                    disabled={isGenerating}
                                    InputProps={{
                                        endAdornment: (
                                            <InputAdornment position="end" style={{ alignSelf: 'flex-end', marginBottom: '8px', marginRight: '16px' }}>
                                                <IconButton
                                                    className={classes.sendButton}
                                                    onClick={handleNextOrFinish}
                                                    disabled={!description.trim() || isGenerating}
                                                    edge="end"
                                                >
                                                    {isGenerating ? (
                                                        <CircularProgress size={24} style={{ color: "#fff" }} />
                                                    ) : (
                                                        <SendIcon />
                                                    )}
                                                </IconButton>
                                            </InputAdornment>
                                        )
                                    }}
                                />
                            </Fade>
                            <GenerationParameters
                                classes={classes}
                                showFidelity={false}
                                transformationPercent={transformationPercent}
                                fidelityPercent={fidelityPercent}
                                onTransformationChange={handleTransformationChange}
                                onFidelityChange={handleFidelityChange}
                                disabled={isGenerating}
                            />
                        </div>
                    ) : (
                        <React.Fragment>
                            <TextField
                                className={classes.descriptionField}
                                label={t("components.new_post.description_optional")}
                                multiline
                                minRows={1}
                                value={description}
                                onChange={handleDescriptionChange}
                                variant="outlined"
                                fullWidth
                                style={{marginBottom: "16px"}}
                            />
                            <UploadZone
                                classes={classes}
                                dropzoneActive={dropzoneActive}
                                inputFileUrl={inputFileUrl}
                                loading={loading}
                                generating={isGenerating}
                                probing={isProbing}
                                processName={processName}
                                loadingPercent={loadingPercent}
                                message={message}
                                onFileUpload={handleFileUpload}
                                onEdit={handleOpenImageEditor}
                                onRemove={handleRemoveUpload}
                                onImageError={handlePreviewImageError}
                            />
                            <GenerationParameters
                                classes={classes}
                                showFidelity={true}
                                transformationPercent={transformationPercent}
                                fidelityPercent={fidelityPercent}
                                onTransformationChange={handleTransformationChange}
                                onFidelityChange={handleFidelityChange}
                                disabled={loading}
                            />
                        </React.Fragment>
                    )}
                </React.Fragment>
            );
            break;

        case 1:
            view = (
                <CanvasPreview
                    classes={classes}
                    preview={preview}
                    quantizedData={quantizedData}
                    editedData={editedData}
                    preferredSize={preferredSize}
                    availableSizes={availableSizes}
                    preloading={preloading}
                    preloadProgress={preloadProgress}
                    showingOriginal={showingOriginal}
                    hasProcessorData={!!processorData}
                    originalImageData={processorData?.originalImageData}
                    onSizeChange={handleSizeChange}
                    onToggleComparison={toggleComparison}
                    onApplyQuantize={handleApplyQuantize}
                    onCancelQuantize={handleCancelQuantize}
                    onDownload={downloadArtwork}
                    onOpenEditor={handleOpenPixelEditor}
                    onResetEdits={handleResetEdits}
                    base64Kb={base64Kb}
                    onCanvasReady={handleCanvasReady}
                    canvasKey={canvasKey}
                />
            );
            break;

        case 2:
            view = (
                <PublishForm
                    classes={classes}
                    title={title}
                    description={description}
                    tags={tags}
                    base64={base64}
                    nsfw={nsfw}
                    licenseCustomization={licenseCustomization}
                    validationErrors={validationErrors}
                    touched={touched}
                    onTitleChange={handleTitleChange}
                    onDescriptionChange={handleDescriptionChange}
                    onTagsChange={handleTagsChange}
                    trendingTags={trendingTags}
                    onNsfwChange={handleNsfwChange}
                    nsfwDetecting={nsfwDetecting}
                    nsfwAutoFlagged={nsfwAutoFlagged}
                    oc={oc}
                    ocLocked={ocLocked}
                    ocAutoOff={ocAutoOff}
                    onOcChange={handleOcChange}
                    aiUsed={aiUsed}
                    aiPrefilled={aiRequired}
                    onAiUsedChange={handleAiUsedChange}
                    onOpenLicense={handleOpenLicense}
                    onFieldBlur={handleFieldBlur}
                />
            );
            break;
    }

    return (
        <React.Fragment>
            {/* Main Dialog */}
            <Dialog
                className={classes.dialog}
                open={open}
                maxWidth={false}
                fullWidth={false}
                disablePortal={false}
                onClose={handleRequestClose}
                keepMounted={false}
            >
                <DialogContent style={{ position: "relative" }}>
                    {view}
                </DialogContent>
                <DialogActions style={{
                    backgroundColor: "#171717",
                    borderRadius: "32px",
                    textAlign: "right",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "16px 24px"
                }}>
                    <Box style={{ textAlign: "left" }}>
                        <Typography variant="body2" style={{ textTransform: "uppercase", marginBottom: "8px", fontWeight: 600, marginTop: 0, fontSize: "1rem", color: "#ccc", lineHeight: 1 }}>
                            {stepLabel}
                        </Typography>
                        <Typography variant="caption" style={{ color: "#999", display: "block", fontSize: "0.875rem", lineHeight: 1.125 }}>
                            {t("components.new_post.wizard_of_creation")}
                        </Typography>
                    </Box>
                    <Box>
                        {currentStep > 0 ? (
                            <Button variant="text" color="primary" onClick={() => handleBackOrCancel()} disabled={isPublishing}>
                                {t("components.new_post.back")}
                            </Button>
                        ): (
                            <Button variant="text" color="primary" onClick={() => handleBackOrCancel()} disabled={isPublishing}>
                                {t("words.close")}
                            </Button>
                        )}
                        <Button
                            size="large"
                            style={{ borderRadius: "32px" }}
                            variant="contained"
                            color="primary"
                            disabled={
                                isPublishing ||
                                (currentStep === 0 && tabValue === 1
                                    ? !description.trim() || isGenerating
                                    : currentStep === 0
                                        // Convert picture: needs a picture in
                                        // the zone that is not being edited,
                                        // probed or converted right now
                                        ? !inputFile || loading || isGenerating || isProbing || editorOpen
                                        : currentStep === 2
                                            ? !isFormValid
                                            : false)
                            }
                            onClick={handleNextOrFinish}
                        >
                            {isPublishing || isProbing ? (
                                <CircularProgress size={24} style={{ color: "#fff" }} />
                            ) : currentStep === 2
                                ? t("components.new_post.publish")
                                : currentStep === 0 && tabValue === 1
                                    ? t("words.generate")
                                    : t("words.next")}
                        </Button>
                    </Box>
                </DialogActions>
            </Dialog>
            {/* Close Confirmation Dialog */}
            <Dialog
                PaperProps={{ classes: { root: classes.whiteDialog } }}
                open={closeConfirmOpen}
                maxWidth="xs"
                disablePortal={false}
                onClose={handleCloseConfirmCancel}
                keepMounted={false}
            >
                <DialogContent>
                    <Typography style={{ marginTop: 8, marginBottom: 24 }} component="h2" variant="h6">
                        {t("components.new_post.are_you_sure")}
                    </Typography>
                    <Typography variant="body2" color="textPrimary" component="p">
                        {t("components.new_post.your_current_artwork_will_be_lost")}
                    </Typography>
                </DialogContent>
                <DialogActions style={{ textAlign: "right" }}>
                    <Button variant="text" color="primary" autoFocus onClick={handleCloseConfirmCancel}>
                        {t("words.cancel")}
                    </Button>
                    <Button variant="contained" color="primary" onClick={handleCloseConfirmOk}>
                        {t("words.close")}
                    </Button>
                </DialogActions>
            </Dialog>
            {/* AI Dialog — opened by "Next" on the Create step. The buttons
                answer the question; the backdrop / Escape just dismiss it. */}
            <Dialog
                PaperProps={{ classes: { root: classes.whiteDialog } }}
                open={useAiOpen}
                maxWidth="xs"
                disablePortal={false}
                onClose={handleCancelUseAi}
                keepMounted={false}
            >
                <DialogContent>
                    <Typography style={{ marginTop: 8, marginBottom: 24 }} component="h2" variant="h6">
                        {t("words.transform_your_picture_with_ai")}
                    </Typography>
                    <Typography variant="body2" color="textPrimary" component="p">
                        {t("components.new_post.the_conversion_process_that_involves_a_style")}<br/>
                        {t("components.new_post.while_being_free_and_anonymous_it_only")}
                    </Typography>
                    <FormControl component="fieldset" style={{ marginTop: 24, marginBottom: 8 }}>
                        <FormLabel component="legend">{t("words.style")}</FormLabel>
                        <RadioGroup
                            aria-label={t("components.new_post.ai_style")}
                            name="AI_STYLE"
                            value={aiStyle}
                            onChange={handleAiStyleChange}
                        >
                            {AI_STYLES.map(({ value, labelKey }) => (
                                <FormControlLabel
                                    key={value}
                                    value={value}
                                    control={<Radio color="primary" />}
                                    label={t(labelKey)}
                                />
                            ))}
                        </RadioGroup>
                    </FormControl>
                    <div className={classes.aiTurbo}>
                        <FormControlLabel
                            control={
                                <Checkbox
                                    color="primary"
                                    checked={aiTurbo}
                                    onChange={handleAiTurboChange}
                                />
                            }
                            label={t("words.turbo_mode")}
                        />
                    </div>
                </DialogContent>
                <DialogActions style={{ textAlign: "right" }}>
                    <Button variant="text" color="primary" autoFocus onClick={() => handleCloseUseAi(false)}>
                        {t("words.no_i_don_t_want")}
                    </Button>
                    <Button variant="contained" color="primary" onClick={() => handleCloseUseAi(true, aiStyle, aiTurbo)}>
                        {t("words.transform")}
                    </Button>
                </DialogActions>
            </Dialog>
            {/* Quantize Dialog */}
            <Dialog
                PaperProps={{ classes: { root: classes.whiteDialog } }}
                open={quantizeDialogOpen}
                maxWidth="md"
                fullWidth
                disablePortal={false}
                onClose={handleCancelQuantize}
                keepMounted={false}
            >
                <DialogContent>
                    <Typography style={{ marginTop: 8, marginBottom: 24 }} component="h2" variant="h6">
                        {t("components.new_post.quantization_settings")}
                    </Typography>

                    <div style={{backgroundColor: "#efefef", marginBottom: -32, padding: "24px 24px 48px 24px", borderRadius: "21px"}}>
                        <Box>
                            <Typography gutterBottom>
                                {t("words.downscale_ratio")}
                            </Typography>
                            <Slider
                                value={quantizeDownscale}
                                onChange={handleQuantizeDownscaleChange}
                                min={1}
                                max={32}
                                step={1}
                                marks={[
                                    { value: 1, label: '1x' },
                                    { value: 4, label: '4x' },
                                    { value: 8, label: '8x' },
                                    { value: 12, label: '12x' },
                                    { value: 16, label: '16x' },
                                    { value: 24, label: '24x' },
                                    { value: 32, label: '32x' }
                                ]}
                                valueLabelDisplay="auto"
                            />
                        </Box>

                        <Box>
                            <Typography gutterBottom>
                                {t("words.number_of_colors")}
                            </Typography>
                            <Slider
                                value={quantizeColors}
                                onChange={handleQuantizeColorsChange}
                                min={2}
                                max={128}
                                step={1}
                                marks={[
                                    { value: 2, label: '2' },
                                    { value: 16, label: '16' },
                                    { value: 32, label: '32' },
                                    { value: 64, label: '64' },
                                    { value: 96, label: '96' },
                                    { value: 128, label: '128' }
                                ]}
                                valueLabelDisplay="auto"
                            />
                        </Box>
                    </div>

                    <Box>
                        <div className="pixelated" style={{ width: "100%", textAlign: "center" }}>
                            <canvas
                                style={{ borderRadius: "21px", width: "100%" }}
                                ref={quantizePreviewCanvasRef}
                            />
                        </div>
                    </Box>
                </DialogContent>
                <DialogActions style={{ textAlign: "right" }}>
                    <Button variant="text" color="primary" onClick={handleCancelQuantize}>
                        {t("words.cancel")}
                    </Button>
                    <Button variant="contained" color="primary" onClick={handleApplyQuantizeFromDialog}>
                        {t("components.new_post.apply")}
                    </Button>
                </DialogActions>
            </Dialog>
            {/* License Customization Dialog */}
            {licenseBase && (
                <LicenseCustomizationDialog
                    open={licenseCustomizationOpen}
                    onClose={handleCloseLicense}
                    onSave={handleSaveLicense}
                    licenseBase={licenseBase}
                    initialCustomization={licenseCustomization}
                />
            )}
            {/* Picture editor (crop / rotate / flip) — opened from the edit
                button on the picked picture. Always gets the ORIGINAL upload
                plus the last edit, so it reopens on the previous frame. The
                output is capped at 2560px, the size the pipeline works at. */}
            <ImageEditor
                open={editorOpen}
                file={uploadOriginal}
                initialEdit={editParams}
                maxOutputSize={2560}
                onClose={handleCloseImageEditor}
                onComplete={handleImageEditorComplete}
            />
            <PixelEditorDialog
                open={pixelEditorOpen}
                image={editedData || quantizedData || preview}
                project={editedData ? editedProject : null}
                onClose={handleClosePixelEditor}
                onSave={handleSavePixelEditor}
            />
            {/* Invisible full-screen drag overlay — rendered at step 0 before a file is
                loaded. pointer-events stays "none" (so clicks pass through to the upload
                button) until the document-level dragenter detects a file, which flips
                isDraggingFile and activates the overlay to catch the drop. */}
            {currentStep === 0 && !inputFile && (
                <Portal container={document.body}>
                    <div
                        onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            try { e.dataTransfer.dropEffect = 'copy'; } catch (_) {}
                        }}
                        onDrop={handleOverlayDrop}
                        style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            zIndex: 99999,
                            pointerEvents: isDraggingFile ? 'auto' : 'none',
                        }}
                    />
                </Portal>
            )}
        </React.Fragment>
    );
}

export default withStyles(styles)(NewPost);