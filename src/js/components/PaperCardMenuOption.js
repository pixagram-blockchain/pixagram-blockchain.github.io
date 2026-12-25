import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import MenuItem from "@material-ui/core/MenuItem";
import MenuList from "@material-ui/core/MenuList";
import Divider from "@material-ui/core/Divider";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import ListItemText from "@material-ui/core/ListItemText";
import Menu from "@material-ui/core/Menu";
import FavoriteIcon from "@material-ui/icons/Favorite";
import FavoriteBorderIcon from "@material-ui/icons/FavoriteBorder";
import ShareIcon from "@material-ui/icons/Share";
import Description from "@material-ui/icons/Description";
import HowToVote from "@material-ui/icons/HowToVote";
import ReportIcon from "@material-ui/icons/Report";
import VisibilityOffIcon from "@material-ui/icons/VisibilityOff";
import VisibilityIcon from "@material-ui/icons/Visibility";
// MUI v4 has no PushPin; alias Bookmark icons for pin visuals.
import PushPinOutlined from "@material-ui/icons/BookmarkBorder";
import PushPin from "@material-ui/icons/Bookmark";
import BookmarkIcon from "@material-ui/icons/Bookmark";
import BookmarkBorderIcon from "@material-ui/icons/BookmarkBorder";
import LinkIcon from "@material-ui/icons/Link";
import OpenInNewRounded from "@material-ui/icons/OpenInNewRounded";
import CodeIcon from "@material-ui/icons/Code";
import EditRounded from "@material-ui/icons/EditRounded";
import TuneRounded from "@material-ui/icons/TuneRounded";
import DeleteOutlineRounded from "@material-ui/icons/DeleteOutlineRounded";
import RepeatRounded from "@material-ui/icons/RepeatRounded";
import MonetizationOnRounded from "@material-ui/icons/MonetizationOnRounded";
import LabelRounded from "@material-ui/icons/LabelRounded";
import HistoryRounded from "@material-ui/icons/HistoryRounded";
import * as actions from "../actions/utils";
import { buildCommentThreadUrl, isDeletedPost } from "../utils/constants";
import { postUrlOf } from "../utils/blogCard";
import { pendingTab } from "../utils/link";
import { resolveThreadUrl } from "../utils/threadRoot";
import { fetchReblogState, recallReblog, setReblog } from "../utils/reblog";
import { isPromotable } from "../utils/promotion";
import { isMintable, isNftPost } from "../utils/nft";
import { isEdited, historyRefOf } from "../utils/postHistory";

import { t, useLanguage } from "../utils/text";

const { memo, useCallback, useEffect, useMemo, useState } = React;

const styles = theme => ({
    menu: {
        "& .MuiPaper-root": {
            backgroundColor: "#1a1a1a",
            borderRadius: "21px"
        },
        "& .MuiMenuItem-root": {
            "&:hover": {
                backgroundColor: "#2a2a2a"
            }
        },
        "& .MuiListItemIcon-root": {
            color: "#999",
            minWidth: 36
        },
        "& .MuiListItemText-primary": {
            color: "#ddd",
            fontSize: 14
        },
        "& .MuiDivider-root": {
            backgroundColor: "#2a2a2a",
            margin: "4px 0"
        }
    }
});

// ── Role helpers ───────────────────────────────────────────────────
const MOD_ROLES = ['owner', 'admin', 'mod'];
const isModOrHigher = role => MOD_ROLES.includes(role);

const getAuthorUsername = author =>
    (author && typeof author === 'object') ? (author.username || author.name || '') : (author || '');

/**
 * Compare function for React.memo
 */
const compareProps = (prevProps, nextProps) => {
    if (prevProps.xy?.[0] !== nextProps.xy?.[0] || prevProps.xy?.[1] !== nextProps.xy?.[1]) {
        return false;
    }
    if (prevProps.onClose !== nextProps.onClose) return false;
    if (prevProps.data !== nextProps.data) return false;
    if (prevProps.classes !== nextProps.classes) return false;
    if (prevProps.api !== nextProps.api) return false;
    if (prevProps.onModerate !== nextProps.onModerate) return false;
    if (prevProps.viewerRole !== nextProps.viewerRole) return false;
    if (prevProps.viewer !== nextProps.viewer) return false;
    if (prevProps.onEditPost !== nextProps.onEditPost) return false;
    if (prevProps.onEditContent !== nextProps.onEditContent) return false;
    if (prevProps.onDeletePost !== nextProps.onDeletePost) return false;
    if (prevProps.onDeleteComment !== nextProps.onDeleteComment) return false;
    if (prevProps.onPromotePost !== nextProps.onPromotePost) return false;
    if (prevProps.onMintNft !== nextProps.onMintNft) return false;
    return true;
};

const PaperCardMenuOption = React.memo(({ classes, data, xy = [], onClose, api, onModerate, viewerRole = null, viewer = null, onEditPost = null, onEditContent = null, onDeletePost = null, onDeleteComment = null, onPromotePost = null, onMintNft = null }) => {
    useLanguage();
    const [isFavorited, setIsFavorited] = useState(false);
    const [isBookmarked, setIsBookmarked] = useState(false);

    // Memoize menu coordinates
    const menuPosition = useMemo(() => {
        const x = xy[0] | 0;
        const y = xy[1] | 0;
        return { x, y };
    }, [xy]);

    // Memoize open state
    const isOpen = useMemo(() => {
        return Boolean(menuPosition.y) || Boolean(menuPosition.x);
    }, [menuPosition.x, menuPosition.y]);

    // Post identity ----------------------------------------------------------
    const community = data?.community || data?.category || '';
    const authorUsername = getAuthorUsername(data?.author);
    const permlink = data?.permlink || '';

    // Post state (mute / pin) — read defensively from bridge-style stats
    const stats = data?.stats || {};
    const isMuted = Boolean(stats.gray || stats.hide);
    const isPinned = Boolean(stats.is_pinned);

    // Permissions derived from viewer props (owned by parent)
    const canModerate = isModOrHigher(viewerRole);

    // ── Ownership (edit/delete own content) ────────────────────────────
    // Cards carry posts on the pages and comments/replies on the Profile
    // tabs — a non-empty parent_author marks the latter. The page that
    // mounts this menu owns the actual dialogs and broadcasts; we only
    // surface the entries it wired callbacks for.
    const isOwner = Boolean(viewer && authorUsername && viewer === authorUsername);
    const isComment = Boolean(data?.parent_author);
    const isBlogPost = (data?._content_type || '') === 'blog';
    // A post minted as an NFT can no longer be edited or deleted: the chain
    // refuses both (its terms, and what they are the terms of, are fixed for
    // good). Neither is offered then — and "delete" here is an edit too.
    const isMinted = isNftPost(data);
    const ownerCanEditDetails = isOwner && !isComment && !isMinted && typeof onEditPost === 'function';
    const ownerCanEditContent = isOwner && !isComment && !isMinted && isBlogPost && typeof onEditContent === 'function';
    const ownerCanDeletePost = isOwner && !isComment && !isMinted && typeof onDeletePost === 'function';
    const ownerCanDeleteComment = isOwner && isComment && typeof onDeleteComment === 'function';
    // "Mint NFTs": the author turns their own artwork post into an NFT with
    // numbered editions. Opens the page's MintNftDialog through `onMintNft`,
    // as the entries below open the page's edit and delete dialogs. Offered
    // on what can be minted from here (utils/nft isMintable: the viewer's own
    // artwork post, not deleted, not minted yet); the dialog reads the post
    // and the chain again before anything is signed.
    const ownerCanMint = typeof onMintNft === 'function' && isMintable(data, viewer);
    const showOwnerSection = ownerCanMint || ownerCanEditDetails || ownerCanEditContent || ownerCanDeletePost || ownerCanDeleteComment;

    const handleEditPost = useCallback(() => {
        if (typeof onEditPost === 'function') onEditPost(data);
        onClose();
    }, [onEditPost, data, onClose]);

    const handleEditContent = useCallback(() => {
        if (typeof onEditContent === 'function') onEditContent(data);
        onClose();
    }, [onEditContent, data, onClose]);

    const handleDeletePost = useCallback(() => {
        if (typeof onDeletePost === 'function') onDeletePost(data);
        onClose();
    }, [onDeletePost, data, onClose]);

    const handleDeleteComment = useCallback(() => {
        if (typeof onDeleteComment === 'function') onDeleteComment(data);
        onClose();
    }, [onDeleteComment, data, onClose]);

    const handleMintNft = useCallback(() => {
        if (typeof onMintNft === 'function') onMintNft(data);
        onClose();
    }, [onMintNft, data, onClose]);

    // ── Reblog / Promote (posts) ───────────────────────────────────────
    // Both act on a post — never on a comment or a reply: the indexer lists
    // neither a reblogged comment nor a promoted one — and both need a
    // logged-in viewer.
    //
    // Reblog is the one broadcast this menu sends itself: there is no
    // dialog and no page state behind it, so nothing for a page to own. It
    // only needs the page to hand over `api` and `viewer`; whoever cares
    // (the viewer's own profile, which gains or loses the entry) hears of it
    // through the API's `reblog_done` event. Never on the viewer's own post:
    // a reblog of it adds nothing, and the API refuses it (BroadcastAPI
    // .reblog says why).
    //
    // Promote opens the page's PromotePostDialog through `onPromotePost`, as
    // the owner entries open the page's edit and delete dialogs. Offered
    // while the post can still be listed under Promoted — until its payout
    // (utils/promotion) — on anyone's post, the viewer's own included.
    const isDeleted = isDeletedPost(data);
    const isPost = Boolean(authorUsername && permlink) && !isComment && !isDeleted;
    const canReblog = isPost && Boolean(viewer) && !isOwner
        && Boolean(api && api.broadcast && typeof api.broadcast.reblog === 'function');
    const canPromote = isPost && Boolean(viewer) && typeof onPromotePost === 'function' && isPromotable(data);
    const showPostSection = canReblog || canPromote;

    // Whether the viewer has reblogged this post — which is what the entry
    // offers: Reblog, or Undo Reblog. Asked when the menu opens on a post
    // (what the viewer did in this session is known at once, the rest is a
    // read) and tagged with the post it was asked for: the menu is ONE
    // instance per page, opened on card after card, and an answer for the
    // previous card must not label this one. Until the answer is in, the
    // entry shows disabled rather than as a "Reblog" that could turn into
    // "Undo Reblog" under the finger.
    const reblogSubject = isOpen && canReblog ? `${viewer}|${authorUsername}/${permlink}` : '';
    const [reblogAnswer, setReblogAnswer] = useState(null); // { subject, reblogged } | null
    useEffect(() => {
        if (!reblogSubject) return undefined;
        let cancelled = false;
        fetchReblogState(api, viewer, authorUsername, permlink).then((answer) => {
            if (!cancelled) setReblogAnswer({ subject: reblogSubject, reblogged: answer });
        });
        return () => { cancelled = true; };
    }, [reblogSubject]); // eslint-disable-line react-hooks/exhaustive-deps
    const reblogged = !reblogSubject ? undefined
        : (reblogAnswer && reblogAnswer.subject === reblogSubject)
            ? reblogAnswer.reblogged
            : recallReblog(viewer, authorUsername, permlink);
    const reblogKnown = reblogged !== undefined;

    const handleReblog = useCallback(() => {
        const undo = reblogged === true;
        onClose();
        // In a block 1.5–4 s from now: say it is on its way.
        actions.trigger_snackbar(t("words.broadcasting"), 2500);
        setReblog(api, viewer, authorUsername, permlink, !undo).then(() => {
            actions.trigger_snackbar(undo
                ? t("components.paper_card_menu_option.reblog_removed")
                : t("components.paper_card_menu_option.reblogged"));
        }).catch((e) => {
            console.warn('[PaperCardMenuOption] reblog failed:', e && e.message);
            actions.trigger_snackbar((e && e.message) || t("components.paper_card_menu_option.failed_to_reblog"));
        });
    }, [api, viewer, authorUsername, permlink, reblogged, onClose]);

    const handlePromote = useCallback(() => {
        if (typeof onPromotePost === 'function') onPromotePost(data);
        onClose();
    }, [onPromotePost, data, onClose]);

    // ── Moderation handlers ────────────────────────────────────────────────
    // These bubble up to the parent (Community.js) which owns the reason
    // dialog and the actual broadcast call.

    const emitModerate = useCallback((op) => {
        if (typeof onModerate === 'function') {
            onModerate(op, {
                community,
                author: authorUsername,
                permlink,
                isMuted,
                isPinned
            });
        }
        onClose();
    }, [onModerate, community, authorUsername, permlink, isMuted, isPinned, onClose]);

    const handleMute    = useCallback(() => emitModerate('mutePost'),    [emitModerate]);
    const handleUnmute  = useCallback(() => emitModerate('unmutePost'),  [emitModerate]);
    const handlePin     = useCallback(() => emitModerate('pinPost'),     [emitModerate]);
    const handleUnpin   = useCallback(() => emitModerate('unpinPost'),   [emitModerate]);

    // ── Existing handlers (unchanged) ──────────────────────────────────────

    const handleFavorite = useCallback(async () => {
        if (!api) {
            setIsFavorited(!isFavorited);
            actions.trigger_snackbar(isFavorited ? t("words.removed_from_favorites") : t("words.added_to_favorites"));
            onClose();
            return;
        }
        setIsFavorited(!isFavorited);
        actions.trigger_snackbar(isFavorited ? t("words.removed_from_favorites") : t("words.added_to_favorites"));
        onClose();
    }, [api, isFavorited, onClose]);

    const handleBookmark = useCallback(async () => {
        if (!api) {
            setIsBookmarked(!isBookmarked);
            actions.trigger_snackbar(isBookmarked ? t("components.paper_card_menu_option.bookmark_removed") : t("components.paper_card_menu_option.bookmarked"));
            onClose();
            return;
        }
        setIsBookmarked(!isBookmarked);
        actions.trigger_snackbar(isBookmarked ? t("components.paper_card_menu_option.bookmark_removed") : t("components.paper_card_menu_option.bookmarked"));
        onClose();
    }, [api, isBookmarked, onClose]);

    const handleShare = useCallback(() => {
        const postUrl = data?.url || data?.permlink
            ? `${window.location.origin}/@${getAuthorUsername(data.author)}/${data.permlink}`
            : window.location.href;

        if (navigator.share) {
            navigator.share({
                title: data?.title || t("components.paper_card_menu_option.check_this_out"),
                text: data?.body?.substring(0, 100) || '',
                url: postUrl
            }).catch(() => { /* user cancelled or error */ });
        } else {
            actions.trigger_share();
        }
        onClose();
    }, [data, onClose]);

    // ── Open in new tab ────────────────────────────────────────────────
    // The address the card itself opens: a post card's post (postUrlOf, what
    // the pages push), a comment or reply card's thread with that comment
    // pinned (buildCommentThreadUrl). On an artwork card this entry is the
    // way to a new tab from the artwork itself, whose browser menu is
    // blocked; the title has the browser's own.
    const openHref = useMemo(() => {
        if (!data || !data.permlink) return null;
        return data.parent_author ? buildCommentThreadUrl(data) : postUrlOf(data);
    }, [data]);

    // A comment card's data usually cannot prove its thread's root (no href
    // on its title either: PaperCardReply resolves it when clicked). The
    // entry then does the same: the tab is opened at once, while this click
    // still counts as the user's (utils/link, pendingTab), and is pointed at
    // the thread once the chain has named its root (utils/threadRoot) — or
    // closed again, with the page's own "could not load" notice, when it
    // cannot. It needs the page to hand this menu its `api`.
    const canResolveThread = !openHref && isComment && Boolean(authorUsername && permlink)
        && Boolean(api && api.content && typeof api.content.getContent === 'function');
    const handleOpenThread = useCallback(() => {
        const tab = pendingTab();
        resolveThreadUrl(api, authorUsername, permlink).then((url) => {
            if (!tab.go(url)) actions.trigger_snackbar(t("components.profile.could_not_load_the_original_post"));
        });
        onClose();
    }, [api, authorUsername, permlink, onClose]);

    const handleCopyLink = useCallback(() => {
        const postUrl = data?.url || data?.permlink
            ? `${window.location.origin}/${data.category || data.community || ''}/@${getAuthorUsername(data.author)}/${data.permlink}`
            : window.location.href;

        navigator.clipboard.writeText(postUrl).then(() => {
            actions.trigger_snackbar(t("words.link_copied_to_clipboard"));
        }).catch(() => {
            actions.trigger_snackbar(t("components.paper_card_menu_option.failed_to_copy_link"));
        });
        onClose();
    }, [data, onClose]);

    const handleVotes = useCallback(() => {
        actions.trigger_votes("+");
        onClose();
    }, [onClose]);

    const handleDetails = useCallback(() => {
        if (data?.permlink && data?.author) {
            const authorName = getAuthorUsername(data.author);
            window.open(`/@${authorName}/${data.permlink}`, "_blank", "noopener,noreferrer");
        }
        onClose();
    }, [data, onClose]);

    const handleDataViewer = useCallback(() => {
        if (data) {
            actions.trigger_data_viewer(data);
        }
        onClose();
    }, [data, onClose]);

    // ── Edit history ───────────────────────────────────────────────────
    // What the post or the comment was before its author changed it, version
    // by version (PostHistoryDialog). Offered to everyone, logged in or not,
    // on content that WAS edited — the card says so (utils/postHistory: its
    // last update is later than its creation) — so the entry itself tells
    // an edited post from one that reads as it was published. Never on a
    // deleted post: the history holds what its author took down. A global
    // dialog like the Data Inspector, so no page has to wire a handler.
    const canShowHistory = isEdited(data) && !isDeleted && historyRefOf(data) !== null;
    const handleHistory = useCallback(() => {
        const ref = historyRefOf(data);
        if (ref) actions.trigger_post_history({ author: ref.author, permlink: ref.permlink, data });
        onClose();
    }, [data, onClose]);

    const handleContextMenu = useCallback((e) => {
        e.preventDefault();
    }, []);

    const paperProps = useMemo(() => ({
        style: {
            overflowY: "overlay",
            contain: "style layout",
            scrollBehavior: "smooth",
            userSelect: "none",
            pointerEvents: isOpen ? "all" : "none"
        }
    }), [isOpen]);

    const menuListProps = useMemo(() => ({ dense: true }), []);
    const transitionDuration = useMemo(() => ({ enter: 125, exit: 250 }), []);
    const anchorPosition = useMemo(() => ({
        top: menuPosition.y,
        left: menuPosition.x
    }), [menuPosition.x, menuPosition.y]);

    const showModSection = canModerate;

    return (
        <Menu
            className={classes.menu}
            PaperProps={paperProps}
            onContextMenu={handleContextMenu}
            MenuListProps={menuListProps}
            transitionDuration={transitionDuration}
            open={isOpen}
            onClose={onClose}
            disablePortal={false}
            keepMounted={true}
            anchorReference="anchorPosition"
            anchorPosition={anchorPosition}
        >
            <MenuList>
                {/* A real link with target="_blank": the browser opens the tab
                    itself, so nothing here can be taken for a pop-up. data-nav
                    keeps the content-link colours off it (theme/overrides). */}
                {openHref && (
                    <MenuItem component="a" href={openHref} target="_blank" rel="noopener" data-nav="" onClick={onClose}>
                        <ListItemIcon>
                            <OpenInNewRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.data_viewer_dialog.open_in_new_tab")} />
                    </MenuItem>
                )}
                {canResolveThread && (
                    <MenuItem onClick={handleOpenThread}>
                        <ListItemIcon>
                            <OpenInNewRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.data_viewer_dialog.open_in_new_tab")} />
                    </MenuItem>
                )}
                <MenuItem onClick={handleCopyLink}>
                    <ListItemIcon>
                        <LinkIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary={t("components.paper_card_menu_option.copy_link")} />
                </MenuItem>
                <MenuItem onClick={handleDataViewer}>
                    <ListItemIcon>
                        <CodeIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary={t("components.paper_card_menu_option.inspect_data")} />
                </MenuItem>
                {canShowHistory && (
                    <MenuItem onClick={handleHistory} data-menu-item="edit-history">
                        <ListItemIcon>
                            <HistoryRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.edit_history")} />
                    </MenuItem>
                )}

                {showPostSection && <Divider />}

                {/* ── Post section — any logged-in viewer, posts only ── */}
                {canReblog && (
                    <MenuItem onClick={handleReblog} disabled={!reblogKnown}>
                        <ListItemIcon>
                            <RepeatRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={reblogged === true
                            ? t("components.paper_card_menu_option.undo_reblog")
                            : t("components.paper_card_menu_option.reblog")} />
                    </MenuItem>
                )}
                {canPromote && (
                    <MenuItem onClick={handlePromote}>
                        <ListItemIcon>
                            <MonetizationOnRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.promote")} />
                    </MenuItem>
                )}

                {showOwnerSection && <Divider />}

                {/* ── Owner section — own posts / comments only ── */}
                {ownerCanMint && (
                    <MenuItem onClick={handleMintNft} data-menu-item="mint-nfts">
                        <ListItemIcon>
                            <LabelRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.mint_nfts")} />
                    </MenuItem>
                )}
                {ownerCanEditContent && (
                    <MenuItem onClick={handleEditContent}>
                        <ListItemIcon>
                            <EditRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.edit_content")} />
                    </MenuItem>
                )}
                {ownerCanEditDetails && (
                    <MenuItem onClick={handleEditPost}>
                        <ListItemIcon>
                            <TuneRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.edit_details")} />
                    </MenuItem>
                )}
                {ownerCanDeletePost && (
                    <MenuItem onClick={handleDeletePost}>
                        <ListItemIcon>
                            <DeleteOutlineRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.delete_post")} />
                    </MenuItem>
                )}
                {ownerCanDeleteComment && (
                    <MenuItem onClick={handleDeleteComment}>
                        <ListItemIcon>
                            <DeleteOutlineRounded fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.delete_comment")} />
                    </MenuItem>
                )}

                {showModSection && <Divider />}

                {/* Pin / Unpin — mods+ only */}
                {canModerate && !isPinned && (
                    <MenuItem onClick={handlePin} className={classes.modItem}>
                        <ListItemIcon>
                            <PushPinOutlined fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.pin_post")} />
                    </MenuItem>
                )}
                {canModerate && isPinned && (
                    <MenuItem onClick={handleUnpin} className={classes.modItem}>
                        <ListItemIcon>
                            <PushPin fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.unpin_post")} />
                    </MenuItem>
                )}

                {/* Mute / Unmute — mods+ only */}
                {canModerate && !isMuted && (
                    <MenuItem onClick={handleMute} className={classes.modItem}>
                        <ListItemIcon>
                            <VisibilityOffIcon fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.mute_post")} />
                    </MenuItem>
                )}
                {canModerate && isMuted && (
                    <MenuItem onClick={handleUnmute} className={classes.modItem}>
                        <ListItemIcon>
                            <VisibilityIcon fontSize="small" />
                        </ListItemIcon>
                        <ListItemText primary={t("components.paper_card_menu_option.unmute_post")} />
                    </MenuItem>
                )}

            </MenuList>
        </Menu>
    );
}, compareProps);

PaperCardMenuOption.displayName = 'PaperCardMenuOption';

export default withStyles(styles)(PaperCardMenuOption);