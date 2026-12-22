import * as React from "preact/compat";
import Card from "@material-ui/core/Card";
import CardHeader from "@material-ui/core/CardHeader";
import CardContent from "@material-ui/core/CardContent";
import ButtonBase from "@material-ui/core/ButtonBase";
import IconButton from "@material-ui/core/IconButton";
import ArrowDropDown from "@material-ui/icons/ArrowDropDown";
import Collapse from "@material-ui/core/Collapse";
import Fade from "@material-ui/core/Fade";
import Grow from "@material-ui/core/Grow";
import AccountBalanceWalletRounded from "@material-ui/icons/AccountBalanceWalletRounded";
import InfoRounded from "@material-ui/icons/InfoRounded";
import DescriptionRounded from "@material-ui/icons/DescriptionRounded";
import Community from "../icons/Community";
import Tabs from "@material-ui/core/Tabs";
import Tab from "@material-ui/core/Tab";
import SwipeableViews from "react-swipeable-views";
import FollowButtons from "./FollowButtons";
import CommunitiesList from "./CommunitiesList";
import ProfileDescription from "./ProfileDescription";
import VotingPowerDisplay from "./VotingPowerDisplay";
import Edit from "@material-ui/icons/Edit";
import { cssBackgroundImage } from "../utils/safeUrl";
import { link } from "../utils/link";
import useMobileCardFit from "../hooks/useMobileCardFit";
import { t, useLanguage } from "../utils/text";

// The picture ButtonBases carry the SAME corner radii as the picture classes
// they wrap (profileImageMobile / profileImageMobileOpened /
// profileImageMobileBig), so the viewer's hero measures the exact shape on
// screen and the ripple clips to it.
const PICTURE_BUTTON_COLLAPSED = { borderRadius: "0px 12px 12px 0px" };
const PICTURE_BUTTON_OPENED = { borderRadius: "8px" };
const PICTURE_BUTTON_BIG = { borderRadius: "24px" };

// Whether the card is slid up out of view. Profile passes `hidden`, a flag
// that flips a few times per scroll; the raw y/scrollTop pair is still
// accepted and reduced to the same flag with the thresholds this card has
// always used.
const isTucked = ({ hidden, y, scrollTop }) => (
    hidden !== undefined ? !!hidden : (48 > y && scrollTop >= 72)
);
const SLIDE_SHOWN = { transform: "translateY(0px)" };
const SLIDE_TUCKED = { transform: "translateY(-96px)" };

// ── Keeping the wallet button on screen ────────────────────────────────
// The button hangs below the card's foot (see hooks/useMobileCardFit), and
// the open card was as tall as its content asked — the lists never under
// 300px — so on a short screen it ran past the bottom edge and took the
// button with it. The lists now shrink into the room left above the
// button, down to MIN_LIST_HEIGHT; below that the body is capped and
// scrolls.
//
// The strip above the lists their tabs sit in (16px margin + 48px tabs).
const LIST_TABS_SPACE = 64;
const LIST_BLOCK_STYLE = { paddingTop: LIST_TABS_SPACE, position: "relative" };
const MIN_LIST_HEIGHT = 160;
// The body the Collapse opens. `contain`: a scroll that reaches its end
// doesn't carry on into the page behind the backdrop.
const BODY_STYLE = { overflowX: "hidden", overflowY: "auto", overscrollBehavior: "contain" };

// Shallow, like the default memo compare, except that the raw scroll numbers
// count only through isTucked. This card renders its whole expanded body
// (tabs, swipeable views, follow buttons, voting power) even while
// collapsed, and a raw-number caller re-rendered all of it on every tick.
const sameProps = (prev, next) => {
    for (const k in prev) {
        if (k !== "y" && k !== "scrollTop" && prev[k] !== next[k]) return false;
    }
    for (const k in next) {
        if (k !== "y" && k !== "scrollTop" && !(k in prev)) return false;
    }
    return isTucked(prev) === isTucked(next);
};

const ProfileMobileCard = React.memo(({
                                          classes,
                                          account,
                                          expanded,
                                          following,
                                          tabValue,
                                          height,
                                          hidden,
                                          y,
                                          scrollTop,
                                          timeAgo,
                                          postsCount,
                                          isOwnProfile,
                                          isLoggedOut,
                                          subscriptions,
                                          vpMana,
                                          rcMana,
                                          onToggleExpanded,
                                          onCloseExpanded,
                                          onOpenFollowersModal,
                                          onOpenFollowingModal,
                                          followersHref,
                                          followingHref,
                                          walletHref,
                                          onToggleFollowing,
                                          onTabChange,
                                          onGoToCommunity,
                                          onCreateCommunity,
                                          onWalletOpen,
                                          onEditProfile,
                                          onOpenPicture
                                      }) => {
    // sameProps ignores everything but prop identity: the labels below follow
    // a language switch through this subscription.
    useLanguage();
    // Measured through the sliding wrapper, the body the Collapse opens and
    // the block the lists sit in.
    const wrapperRef = React.useRef(null);
    const bodyRef = React.useRef(null);
    const listRef = React.useRef(null);
    const fit = useMobileCardFit({ expanded, height, wrapperRef, bodyRef, listRef });

    // As tall as the window-height formula asks (300–720px), but no taller
    // than the room above the wallet button allows.
    const preferredListHeight = Math.max(300, Math.min(height - 600, 720));
    const listHeight = fit && fit.listRoom != null
        ? Math.min(preferredListHeight, Math.max(MIN_LIST_HEIGHT, fit.listRoom - LIST_TABS_SPACE))
        : preferredListHeight;
    const bodyStyle = React.useMemo(
        () => (fit ? { ...BODY_STYLE, maxHeight: fit.bodyMaxHeight } : BODY_STYLE),
        [fit]
    );

    const handleTabChange = React.useCallback((e, v) => {
        onTabChange(e, v);
    }, [onTabChange]);

    // Tabs.onChange is (event, value) but SwipeableViews.onChangeIndex is
    // (index, indexLatest, meta). Wiring handleTabChange straight into
    // onChangeIndex handed the parent the PREVIOUS index as the value, so a
    // swipe moved the slide but the tab never followed. Same shape as
    // MetadataPanel's (v) => handleTabChange({}, v).
    const handleSwipeIndexChange = React.useCallback((index) => {
        handleTabChange({}, index);
    }, [handleTabChange]);

    // The Edit button sits INSIDE the big picture; its click must not bubble
    // into the picture's ButtonBase and open the viewer as well.
    const handleEditClick = React.useCallback((e) => {
        e.stopPropagation();
        onEditProfile?.(e);
    }, [onEditProfile]);

    // Dismiss on a real CLICK on the backdrop (not a pointer/touch-down), and
    // consume the event. Closing on the actual click keeps the backdrop "live"
    // (pointerEvents:auto) at the moment the click fires, so it absorbs the tap
    // instead of the menu closing on touchstart and letting the synthesized
    // click fall through to a feed card behind it (which would open a post).
    const handleBackdropClick = React.useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        onCloseExpanded();
    }, [onCloseExpanded]);

    const swipeableViewScrollTop = React.useCallback(() => {
        let views = document.getElementsByClassName("react-swipeable-view-container");
        let view = views.item(0);
        if (view) {
            let child = view.children.item(0);
            if (child) {
                child.style.scrollBehavior = "smooth";
                child.scrollTop = 0;
            }
        }
    }, []);

    React.useEffect(() => {
        if (expanded) {
            swipeableViewScrollTop();
        }
    }, [tabValue, expanded, swipeableViewScrollTop]);

    const username = account?.name || '';
    const customDisplayName = account?._profile?.display_name || null;
    const displayName = customDisplayName || username || t("components.profile_mobile_card.unknown");
    // No picture: the plain tile, as on desktop (ProfileSidebar). Not another
    // chain's avatar for the same name, and nothing from a third-party host,
    // which a cross-origin isolated page may not load.
    const profileBg = cssBackgroundImage(account?._profile?.profile_image);
    const profileTile = profileBg === "none" ? { backgroundColor: "#1e1e1e" } : { backgroundImage: profileBg };
    const description = account?._profile?.about || '';

    const mobileTitle = customDisplayName
        ? <span><span style={{fontWeight: "bold"}}>{`@${username}`}</span> <span>{`(${customDisplayName})`}</span></span>
        : <span style={{fontWeight: "bold"}}>{`@${username}`}</span>;

    return (
        <React.Fragment>
            <div
                className={`${classes.mobileBackdrop} ${expanded ? classes.mobileBackdropVisible : classes.mobileBackdropHidden}`}
                onClick={handleBackdropClick}
                aria-hidden={!expanded}
            />
            <div ref={wrapperRef} className={classes.viewMobile} style={isTucked({ hidden, y, scrollTop }) ? SLIDE_TUCKED : SLIDE_SHOWN}>
                <Card className={(expanded ? classes.viewMobileCardOpened : classes.viewMobileCard)} >
                    <CardHeader
                        onClick={onToggleExpanded}
                        data-tour="profile-card-toggle"
                        avatar={
                            /* Tap → PictureDialog. usePictureDialog stops the click
                               here so the CardHeader's expand toggle doesn't fire too. */
                            <ButtonBase onClick={onOpenPicture} style={expanded ? PICTURE_BUTTON_OPENED : PICTURE_BUTTON_COLLAPSED}>
                                <div className={(expanded ? classes.profileImageMobileOpened : classes.profileImageMobile) + " pixelated"}
                                     style={profileTile}
                                     alt={displayName + " (@" + username + ")"}>
                                </div>
                            </ButtonBase>
                        }
                        action={
                            <IconButton aria-label={t("words.settings")}>
                                <ArrowDropDown style={{transition: "transform 225ms cubic-bezier(0.4, 0, 0.2, 1) 5ms !important", transform: `rotate(${expanded ? -180: 0}deg)`}} />
                            </IconButton>
                        }
                        title={mobileTitle}
                        subheader={description}
                    />
                    <Collapse in={expanded} timeout="auto">
                        {/* Capped to the room above the wallet button; scrolls when it has to. */}
                        <div ref={bodyRef} style={bodyStyle}>
                            <CardContent>
                                <div style={{display: "flex"}}>
                                    <Fade in={expanded} timeout={450}>
                                        <ButtonBase onClick={onOpenPicture} style={PICTURE_BUTTON_BIG}>
                                            <div className={classes.profileImageMobileBig + " pixelated"}
                                                 style={profileTile}
                                                 alt={displayName + " (@" + username + ")"}>
                                                {isOwnProfile && (
                                                    <IconButton onClick={handleEditClick} className={classes.menuButtonEdit}><Edit/></IconButton>
                                                )}
                                            </div>
                                        </ButtonBase>
                                    </Fade>
                                    <Fade in={expanded} timeout={450}>
                                        <div style={{width: "100%"}}>
                                            <FollowButtons
                                                classes={classes}
                                                following={following}
                                                isOwnProfile={isOwnProfile}
                                                isLoggedOut={isLoggedOut}
                                                followerCount={account?.follower_count}
                                                followingCount={account?.following_count}
                                                onOpenFollowersModal={onOpenFollowersModal}
                                                onOpenFollowingModal={onOpenFollowingModal}
                                                followersHref={followersHref}
                                                followingHref={followingHref}
                                                onToggleFollowing={onToggleFollowing}
                                                isMobile={true}
                                            />
                                        </div>
                                    </Fade>
                                </div>
                            </CardContent>
                            <div ref={listRef} style={LIST_BLOCK_STYLE}>
                                <Tabs
                                    className={classes.cardTabs}
                                    value={tabValue}
                                    variant="fullWidth"
                                    indicatorColor="primary"
                                    textColor="primary"
                                    onChange={handleTabChange}
                                    fullwidth={true}
                                >
                                    <Tab icon={<Community/>} />
                                    <Tab icon={<DescriptionRounded/>} />
                                    <Tab icon={<InfoRounded/>} />
                                </Tabs>
                                <SwipeableViews ignoreNativeScroll={true}
                                                animateHeight={false}
                                                containerStyle={{height: listHeight}}
                                                animateTransitions={true}
                                                disableLazyLoading={true}
                                                resistance={true}
                                                springConfig={{tension: 450, friction: 60, duration: '120ms', easeFunction: 'cubic-bezier(0.280, 0.840, 0.420, 1)', delay: '5ms'}}
                                                index={tabValue}
                                                onChangeIndex={handleSwipeIndexChange}
                                                disabled={false}
                                                key={"swipe-able-view-profile"}>
                                    <div key={"communities"} className={classes.metadataSwipeableViews}>
                                        <CommunitiesList
                                            classes={classes}
                                            subscriptions={subscriptions}
                                            onGoToCommunity={onGoToCommunity}
                                            onCreateCommunity={onCreateCommunity}
                                        />
                                    </div>
                                    <div key={"know-more-about"} className={classes.metadataSwipeableViews}>
                                        <ProfileDescription classes={classes} account={account} />
                                    </div>
                                    <div key={"meta-information"} className={classes.metadataSwipeableViews}>
                                        <VotingPowerDisplay
                                            classes={classes}
                                            timeAgo={timeAgo}
                                            postsCount={postsCount}
                                            account={account}
                                            vpMana={vpMana}
                                            rcMana={rcMana}
                                        />
                                    </div>
                                </SwipeableViews>
                            </div>
                        </div>
                    </Collapse>
                    <Grow
                        in={expanded}
                        timeout={{ enter: 300, exit: 180 }}
                        style={{ transformOrigin: "center center", transitionDelay: expanded ? "300ms" : "0ms" }}
                        unmountOnExit
                    >
                        <div className={classes.walletMobileButtons}>
                            <IconButton className={classes.walletMobileButton} {...link(walletHref, onWalletOpen)} data-tour="profile-wallet"><AccountBalanceWalletRounded/></IconButton>
                        </div>
                    </Grow>
                </Card>
            </div>
        </React.Fragment>
    );
}, sameProps);

export default ProfileMobileCard;