---
id: zero.design-system.icons
type: reference
audience: [developer, agent, operator]
owner: design-system
status: draft
visibility: internal
system: design-system
feature: icons
maturity: supported
applies_to: ["Animated icon refresh on 2.20.0 source, pending release"]
modes: ["React browser UI", "SSR markup", "managed frontend styling"]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.0"
  commit: "407dabea3882ff708435ddc763957945f97a19a2"
  snapshot: dirty
  date: "2026-12-19"
  evidence_level: source-observed
---

# Named Animated Icons

[Design-system index](./index.md) · [Documentation index](../../index.md)

Zero includes the 773 icons in the [Animate UI registry](https://animate-ui.com/r/registry.json)
at the [reviewed revision](https://github.com/imskyleen/animate-ui/tree/bb02a8258a0d50908c940b9d2cf17ef89ce3400b/apps/v2/registry).
The 392 Lucide icons keep their unprefixed names. The 381 Hugeicons use
`Huge` for React components and `hugeicons-` for registry keys.

```tsx
import { BellRing, HugeBellRing, ZeroIcon } from '@zero/framework/icons';

export function NotificationIcons() {
  return <>
    <BellRing size={20} animateOnHover aria-label="Lucide notification" />
    <HugeBellRing size={20} animateOnHover aria-label="Hugeicons notification" />
    <ZeroIcon name="hugeicons-bell-ring" size={20} aria-hidden="true" />
  </>;
}
```

Use named imports for fixed icons so bundlers can drop unused artwork. Each
`Foo` and `FooIcon` share one implementation with `FooProps` and `FooIconProps`
types. Root and React entrypoints expose the animation context and registry
helpers. Dynamic lookup keeps the full catalog available synchronously.

The refresh is in source pending release. Before using new names in an app,
check the installed package's `zeroAnimatedIconNames`. No extra dependency,
provider or configuration is required.

## Complete Pack

| Canonical registry name | Named import | Equivalent alias |
| --- | --- | --- |
| `accessibility` | `Accessibility` | `AccessibilityIcon` |
| `activity` | `Activity` | `ActivityIcon` |
| `airplay` | `Airplay` | `AirplayIcon` |
| `alarm-clock` | `AlarmClock` | `AlarmClockIcon` |
| `align-center-horizontal` | `AlignCenterHorizontal` | `AlignCenterHorizontalIcon` |
| `align-center-vertical` | `AlignCenterVertical` | `AlignCenterVerticalIcon` |
| `align-end-horizontal` | `AlignEndHorizontal` | `AlignEndHorizontalIcon` |
| `align-end-vertical` | `AlignEndVertical` | `AlignEndVerticalIcon` |
| `align-horizontal-distribute-center` | `AlignHorizontalDistributeCenter` | `AlignHorizontalDistributeCenterIcon` |
| `align-start-horizontal` | `AlignStartHorizontal` | `AlignStartHorizontalIcon` |
| `align-start-vertical` | `AlignStartVertical` | `AlignStartVerticalIcon` |
| `align-vertical-distribute-center` | `AlignVerticalDistributeCenter` | `AlignVerticalDistributeCenterIcon` |
| `archive` | `Archive` | `ArchiveIcon` |
| `arrow-down` | `ArrowDown` | `ArrowDownIcon` |
| `arrow-left` | `ArrowLeft` | `ArrowLeftIcon` |
| `arrow-right` | `ArrowRight` | `ArrowRightIcon` |
| `arrow-up` | `ArrowUp` | `ArrowUpIcon` |
| `arrow-up-down` | `ArrowUpDown` | `ArrowUpDownIcon` |
| `audio-lines` | `AudioLines` | `AudioLinesIcon` |
| `axe` | `Axe` | `AxeIcon` |
| `axis-3d` | `Axis3D` | `Axis3DIcon` |
| `badge-check` | `BadgeCheck` | `BadgeCheckIcon` |
| `battery-charging` | `BatteryCharging` | `BatteryChargingIcon` |
| `battery-full` | `BatteryFull` | `BatteryFullIcon` |
| `battery-low` | `BatteryLow` | `BatteryLowIcon` |
| `battery-medium` | `BatteryMedium` | `BatteryMediumIcon` |
| `bell` | `Bell` | `BellIcon` |
| `bell-off` | `BellOff` | `BellOffIcon` |
| `bell-ring` | `BellRing` | `BellRingIcon` |
| `between-horizontal-end` | `BetweenHorizontalEnd` | `BetweenHorizontalEndIcon` |
| `between-horizontal-start` | `BetweenHorizontalStart` | `BetweenHorizontalStartIcon` |
| `between-vertical-end` | `BetweenVerticalEnd` | `BetweenVerticalEndIcon` |
| `between-vertical-start` | `BetweenVerticalStart` | `BetweenVerticalStartIcon` |
| `binary` | `Binary` | `BinaryIcon` |
| `blend` | `Blend` | `BlendIcon` |
| `blocks` | `Blocks` | `BlocksIcon` |
| `bluetooth` | `Bluetooth` | `BluetoothIcon` |
| `book-open` | `BookOpen` | `BookOpenIcon` |
| `book-text` | `BookText` | `BookTextIcon` |
| `bookmark` | `Bookmark` | `BookmarkIcon` |
| `bookmark-check` | `BookmarkCheck` | `BookmarkCheckIcon` |
| `bookmark-plus` | `BookmarkPlus` | `BookmarkPlusIcon` |
| `bot` | `Bot` | `BotIcon` |
| `bot-message-square` | `BotMessageSquare` | `BotMessageSquareIcon` |
| `bot-off` | `BotOff` | `BotOffIcon` |
| `brush` | `Brush` | `BrushIcon` |
| `brush-cleaning` | `BrushCleaning` | `BrushCleaningIcon` |
| `calendar` | `Calendar` | `CalendarIcon` |
| `calendar-check` | `CalendarCheck` | `CalendarCheckIcon` |
| `calendar-clock` | `CalendarClock` | `CalendarClockIcon` |
| `calendar-days` | `CalendarDays` | `CalendarDaysIcon` |
| `calendar-plus` | `CalendarPlus` | `CalendarPlusIcon` |
| `camera` | `Camera` | `CameraIcon` |
| `cast` | `Cast` | `CastIcon` |
| `cctv` | `Cctv` | `CctvIcon` |
| `chart-bar` | `ChartBar` | `ChartBarIcon` |
| `chart-bar-decreasing` | `ChartBarDecreasing` | `ChartBarDecreasingIcon` |
| `chart-bar-increasing` | `ChartBarIncreasing` | `ChartBarIncreasingIcon` |
| `chart-column` | `ChartColumn` | `ChartColumnIcon` |
| `chart-column-decreasing` | `ChartColumnDecreasing` | `ChartColumnDecreasingIcon` |
| `chart-column-increasing` | `ChartColumnIncreasing` | `ChartColumnIncreasingIcon` |
| `chart-line` | `ChartLine` | `ChartLineIcon` |
| `chart-no-axes-column` | `ChartNoAxesColumn` | `ChartNoAxesColumnIcon` |
| `chart-no-axes-column-decreasing` | `ChartNoAxesColumnDecreasing` | `ChartNoAxesColumnDecreasingIcon` |
| `chart-no-axes-column-increasing` | `ChartNoAxesColumnIncreasing` | `ChartNoAxesColumnIncreasingIcon` |
| `chart-scatter` | `ChartScatter` | `ChartScatterIcon` |
| `chart-spline` | `ChartSpline` | `ChartSplineIcon` |
| `check` | `Check` | `CheckIcon` |
| `check-check` | `CheckCheck` | `CheckCheckIcon` |
| `check-line` | `CheckLine` | `CheckLineIcon` |
| `cherry` | `Cherry` | `CherryIcon` |
| `chevron-down` | `ChevronDown` | `ChevronDownIcon` |
| `chevron-left` | `ChevronLeft` | `ChevronLeftIcon` |
| `chevron-left-right` | `ChevronLeftRight` | `ChevronLeftRightIcon` |
| `chevron-right` | `ChevronRight` | `ChevronRightIcon` |
| `chevron-up` | `ChevronUp` | `ChevronUpIcon` |
| `chevron-up-down` | `ChevronUpDown` | `ChevronUpDownIcon` |
| `circle-alert` | `CircleAlert` | `CircleAlertIcon` |
| `circle-check` | `CircleCheck` | `CircleCheckIcon` |
| `circle-check-big` | `CircleCheckBig` | `CircleCheckBigIcon` |
| `circle-plus` | `CirclePlus` | `CirclePlusIcon` |
| `circle-question-mark` | `CircleQuestionMark` | `CircleQuestionMarkIcon` |
| `circle-user-round` | `CircleUserRound` | `CircleUserRoundIcon` |
| `circle-x` | `CircleX` | `CircleXIcon` |
| `circuit-board` | `CircuitBoard` | `CircuitBoardIcon` |
| `clapperboard` | `Clapperboard` | `ClapperboardIcon` |
| `clipboard` | `Clipboard` | `ClipboardIcon` |
| `clipboard-check` | `ClipboardCheck` | `ClipboardCheckIcon` |
| `clipboard-list` | `ClipboardList` | `ClipboardListIcon` |
| `clock` | `Clock` | `ClockIcon` |
| `clock-1` | `Clock1` | `Clock1Icon` |
| `clock-10` | `Clock10` | `Clock10Icon` |
| `clock-11` | `Clock11` | `Clock11Icon` |
| `clock-12` | `Clock12` | `Clock12Icon` |
| `clock-2` | `Clock2` | `Clock2Icon` |
| `clock-3` | `Clock3` | `Clock3Icon` |
| `clock-4` | `Clock4` | `Clock4Icon` |
| `clock-5` | `Clock5` | `Clock5Icon` |
| `clock-6` | `Clock6` | `Clock6Icon` |
| `clock-7` | `Clock7` | `Clock7Icon` |
| `clock-8` | `Clock8` | `Clock8Icon` |
| `clock-9` | `Clock9` | `Clock9Icon` |
| `clock-alert` | `ClockAlert` | `ClockAlertIcon` |
| `clock-arrow-down` | `ClockArrowDown` | `ClockArrowDownIcon` |
| `clock-arrow-up` | `ClockArrowUp` | `ClockArrowUpIcon` |
| `clock-check` | `ClockCheck` | `ClockCheckIcon` |
| `clock-fading` | `ClockFading` | `ClockFadingIcon` |
| `clock-plus` | `ClockPlus` | `ClockPlusIcon` |
| `cloud-download` | `CloudDownload` | `CloudDownloadIcon` |
| `cloud-drizzle` | `CloudDrizzle` | `CloudDrizzleIcon` |
| `cloud-hail` | `CloudHail` | `CloudHailIcon` |
| `cloud-lightning` | `CloudLightning` | `CloudLightningIcon` |
| `cloud-moon` | `CloudMoon` | `CloudMoonIcon` |
| `cloud-moon-rain` | `CloudMoonRain` | `CloudMoonRainIcon` |
| `cloud-rain` | `CloudRain` | `CloudRainIcon` |
| `cloud-rain-wind` | `CloudRainWind` | `CloudRainWindIcon` |
| `cloud-snow` | `CloudSnow` | `CloudSnowIcon` |
| `cloud-sun` | `CloudSun` | `CloudSunIcon` |
| `cloud-sun-rain` | `CloudSunRain` | `CloudSunRainIcon` |
| `cloud-upload` | `CloudUpload` | `CloudUploadIcon` |
| `coffee` | `Coffee` | `CoffeeIcon` |
| `cog` | `Cog` | `CogIcon` |
| `compass` | `Compass` | `CompassIcon` |
| `contrast` | `Contrast` | `ContrastIcon` |
| `copy` | `Copy` | `CopyIcon` |
| `credit-card` | `CreditCard` | `CreditCardIcon` |
| `crop` | `Crop` | `CropIcon` |
| `cross` | `Cross` | `CrossIcon` |
| `crown` | `Crown` | `CrownIcon` |
| `disc-3` | `Disc3` | `Disc3Icon` |
| `download` | `Download` | `DownloadIcon` |
| `droplet` | `Droplet` | `DropletIcon` |
| `ellipsis` | `Ellipsis` | `EllipsisIcon` |
| `ellipsis-vertical` | `EllipsisVertical` | `EllipsisVerticalIcon` |
| `equal-not` | `EqualNot` | `EqualNotIcon` |
| `ev-charger` | `EvCharger` | `EvChargerIcon` |
| `expand` | `Expand` | `ExpandIcon` |
| `external-link` | `ExternalLink` | `ExternalLinkIcon` |
| `eye` | `Eye` | `EyeIcon` |
| `eye-closed` | `EyeClosed` | `EyeClosedIcon` |
| `eye-off` | `EyeOff` | `EyeOffIcon` |
| `fan` | `Fan` | `FanIcon` |
| `fast-forward` | `FastForward` | `FastForwardIcon` |
| `file` | `File` | `FileIcon` |
| `file-check` | `FileCheck` | `FileCheckIcon` |
| `file-clock` | `FileClock` | `FileClockIcon` |
| `file-plus` | `FilePlus` | `FilePlusIcon` |
| `file-text` | `FileText` | `FileTextIcon` |
| `file-x` | `FileX` | `FileXIcon` |
| `fingerprint` | `Fingerprint` | `FingerprintIcon` |
| `flag` | `Flag` | `FlagIcon` |
| `flame` | `Flame` | `FlameIcon` |
| `folder` | `Folder` | `FolderIcon` |
| `folder-clock` | `FolderClock` | `FolderClockIcon` |
| `folder-open` | `FolderOpen` | `FolderOpenIcon` |
| `forklift` | `Forklift` | `ForkliftIcon` |
| `forward` | `Forward` | `ForwardIcon` |
| `frame` | `Frame` | `FrameIcon` |
| `gallery-horizontal` | `GalleryHorizontal` | `GalleryHorizontalIcon` |
| `gallery-horizontal-end` | `GalleryHorizontalEnd` | `GalleryHorizontalEndIcon` |
| `gallery-vertical` | `GalleryVertical` | `GalleryVerticalIcon` |
| `gallery-vertical-end` | `GalleryVerticalEnd` | `GalleryVerticalEndIcon` |
| `gauge` | `Gauge` | `GaugeIcon` |
| `gavel` | `Gavel` | `GavelIcon` |
| `ghost` | `Ghost` | `GhostIcon` |
| `gift` | `Gift` | `GiftIcon` |
| `globe` | `Globe` | `GlobeIcon` |
| `graduation-cap` | `GraduationCap` | `GraduationCapIcon` |
| `group` | `Group` | `GroupIcon` |
| `hammer` | `Hammer` | `HammerIcon` |
| `headphones` | `Headphones` | `HeadphonesIcon` |
| `heart` | `Heart` | `HeartIcon` |
| `hourglass` | `Hourglass` | `HourglassIcon` |
| `house` | `House` | `HouseIcon` |
| `house-wifi` | `HouseWifi` | `HouseWifiIcon` |
| `image` | `Image` | `ImageIcon` |
| `infinity` | `Infinity` | `InfinityIcon` |
| `info` | `Info` | `InfoIcon` |
| `kanban` | `Kanban` | `KanbanIcon` |
| `key` | `Key` | `KeyIcon` |
| `key-round` | `KeyRound` | `KeyRoundIcon` |
| `layers` | `Layers` | `LayersIcon` |
| `layers-2` | `Layers2` | `Layers2Icon` |
| `layout-dashboard` | `LayoutDashboard` | `LayoutDashboardIcon` |
| `layout-template` | `LayoutTemplate` | `LayoutTemplateIcon` |
| `leaf` | `Leaf` | `LeafIcon` |
| `library-big` | `LibraryBig` | `LibraryBigIcon` |
| `lightbulb` | `Lightbulb` | `LightbulbIcon` |
| `lightbulb-off` | `LightbulbOff` | `LightbulbOffIcon` |
| `link` | `Link` | `LinkIcon` |
| `link-2` | `Link2` | `Link2Icon` |
| `list` | `List` | `ListIcon` |
| `list-filter` | `ListFilter` | `ListFilterIcon` |
| `loader` | `Loader` | `LoaderIcon` |
| `loader-circle` | `LoaderCircle` | `LoaderCircleIcon` |
| `loader-pinwheel` | `LoaderPinwheel` | `LoaderPinwheelIcon` |
| `lock` | `Lock` | `LockIcon` |
| `lock-keyhole` | `LockKeyhole` | `LockKeyholeIcon` |
| `lock-keyhole-open` | `LockKeyholeOpen` | `LockKeyholeOpenIcon` |
| `lock-open` | `LockOpen` | `LockOpenIcon` |
| `log-in` | `LogIn` | `LogInIcon` |
| `log-out` | `LogOut` | `LogOutIcon` |
| `mail` | `Mail` | `MailIcon` |
| `mail-check` | `MailCheck` | `MailCheckIcon` |
| `mail-open` | `MailOpen` | `MailOpenIcon` |
| `map-pin` | `MapPin` | `MapPinIcon` |
| `map-pin-off` | `MapPinOff` | `MapPinOffIcon` |
| `maximize` | `Maximize` | `MaximizeIcon` |
| `megaphone` | `Megaphone` | `MegaphoneIcon` |
| `menu` | `Menu` | `MenuIcon` |
| `message-circle` | `MessageCircle` | `MessageCircleIcon` |
| `message-circle-code` | `MessageCircleCode` | `MessageCircleCodeIcon` |
| `message-circle-dashed` | `MessageCircleDashed` | `MessageCircleDashedIcon` |
| `message-circle-heart` | `MessageCircleHeart` | `MessageCircleHeartIcon` |
| `message-circle-more` | `MessageCircleMore` | `MessageCircleMoreIcon` |
| `message-circle-off` | `MessageCircleOff` | `MessageCircleOffIcon` |
| `message-circle-plus` | `MessageCirclePlus` | `MessageCirclePlusIcon` |
| `message-circle-question` | `MessageCircleQuestion` | `MessageCircleQuestionIcon` |
| `message-circle-warning` | `MessageCircleWarning` | `MessageCircleWarningIcon` |
| `message-circle-x` | `MessageCircleX` | `MessageCircleXIcon` |
| `message-square` | `MessageSquare` | `MessageSquareIcon` |
| `message-square-code` | `MessageSquareCode` | `MessageSquareCodeIcon` |
| `message-square-dashed` | `MessageSquareDashed` | `MessageSquareDashedIcon` |
| `message-square-diff` | `MessageSquareDiff` | `MessageSquareDiffIcon` |
| `message-square-dot` | `MessageSquareDot` | `MessageSquareDotIcon` |
| `message-square-heart` | `MessageSquareHeart` | `MessageSquareHeartIcon` |
| `message-square-more` | `MessageSquareMore` | `MessageSquareMoreIcon` |
| `message-square-off` | `MessageSquareOff` | `MessageSquareOffIcon` |
| `message-square-plus` | `MessageSquarePlus` | `MessageSquarePlusIcon` |
| `message-square-quote` | `MessageSquareQuote` | `MessageSquareQuoteIcon` |
| `message-square-share` | `MessageSquareShare` | `MessageSquareShareIcon` |
| `message-square-text` | `MessageSquareText` | `MessageSquareTextIcon` |
| `message-square-warning` | `MessageSquareWarning` | `MessageSquareWarningIcon` |
| `message-square-x` | `MessageSquareX` | `MessageSquareXIcon` |
| `mic` | `Mic` | `MicIcon` |
| `mic-off` | `MicOff` | `MicOffIcon` |
| `minimize` | `Minimize` | `MinimizeIcon` |
| `minus` | `Minus` | `MinusIcon` |
| `moon` | `Moon` | `MoonIcon` |
| `moon-star` | `MoonStar` | `MoonStarIcon` |
| `move-down` | `MoveDown` | `MoveDownIcon` |
| `move-left` | `MoveLeft` | `MoveLeftIcon` |
| `move-right` | `MoveRight` | `MoveRightIcon` |
| `move-up` | `MoveUp` | `MoveUpIcon` |
| `music` | `Music` | `MusicIcon` |
| `nfc` | `Nfc` | `NfcIcon` |
| `notebook-pen` | `NotebookPen` | `NotebookPenIcon` |
| `octagon-alert` | `OctagonAlert` | `OctagonAlertIcon` |
| `orbit` | `Orbit` | `OrbitIcon` |
| `paintbrush` | `Paintbrush` | `PaintbrushIcon` |
| `palette` | `Palette` | `PaletteIcon` |
| `panel-bottom` | `PanelBottom` | `PanelBottomIcon` |
| `panel-bottom-close` | `PanelBottomClose` | `PanelBottomCloseIcon` |
| `panel-bottom-open` | `PanelBottomOpen` | `PanelBottomOpenIcon` |
| `panel-left` | `PanelLeft` | `PanelLeftIcon` |
| `panel-left-close` | `PanelLeftClose` | `PanelLeftCloseIcon` |
| `panel-left-open` | `PanelLeftOpen` | `PanelLeftOpenIcon` |
| `panel-right` | `PanelRight` | `PanelRightIcon` |
| `panel-right-close` | `PanelRightClose` | `PanelRightCloseIcon` |
| `panel-right-open` | `PanelRightOpen` | `PanelRightOpenIcon` |
| `panel-top` | `PanelTop` | `PanelTopIcon` |
| `panel-top-close` | `PanelTopClose` | `PanelTopCloseIcon` |
| `panel-top-open` | `PanelTopOpen` | `PanelTopOpenIcon` |
| `paperclip` | `Paperclip` | `PaperclipIcon` |
| `party-popper` | `PartyPopper` | `PartyPopperIcon` |
| `pause` | `Pause` | `PauseIcon` |
| `pencil` | `Pencil` | `PencilIcon` |
| `pencil-line` | `PencilLine` | `PencilLineIcon` |
| `pencil-ruler` | `PencilRuler` | `PencilRulerIcon` |
| `phone` | `Phone` | `PhoneIcon` |
| `phone-call` | `PhoneCall` | `PhoneCallIcon` |
| `phone-incoming` | `PhoneIncoming` | `PhoneIncomingIcon` |
| `phone-outgoing` | `PhoneOutgoing` | `PhoneOutgoingIcon` |
| `pickaxe` | `Pickaxe` | `PickaxeIcon` |
| `pin` | `Pin` | `PinIcon` |
| `pin-off` | `PinOff` | `PinOffIcon` |
| `pipette` | `Pipette` | `PipetteIcon` |
| `plane-takeoff` | `PlaneTakeoff` | `PlaneTakeoffIcon` |
| `play` | `Play` | `PlayIcon` |
| `plug-zap` | `PlugZap` | `PlugZapIcon` |
| `plus` | `Plus` | `PlusIcon` |
| `power` | `Power` | `PowerIcon` |
| `printer` | `Printer` | `PrinterIcon` |
| `radio` | `Radio` | `RadioIcon` |
| `radio-tower` | `RadioTower` | `RadioTowerIcon` |
| `redo` | `Redo` | `RedoIcon` |
| `redo-2` | `Redo2` | `Redo2Icon` |
| `refresh-ccw` | `RefreshCcw` | `RefreshCcwIcon` |
| `refresh-ccw-dot` | `RefreshCcwDot` | `RefreshCcwDotIcon` |
| `refresh-cw` | `RefreshCw` | `RefreshCwIcon` |
| `refresh-cw-off` | `RefreshCwOff` | `RefreshCwOffIcon` |
| `repeat` | `Repeat` | `RepeatIcon` |
| `reply` | `Reply` | `ReplyIcon` |
| `rewind` | `Rewind` | `RewindIcon` |
| `rocket` | `Rocket` | `RocketIcon` |
| `rotate-ccw` | `RotateCcw` | `RotateCcwIcon` |
| `rotate-ccw-key` | `RotateCcwKey` | `RotateCcwKeyIcon` |
| `rotate-cw` | `RotateCw` | `RotateCwIcon` |
| `route` | `Route` | `RouteIcon` |
| `router` | `Router` | `RouterIcon` |
| `save` | `Save` | `SaveIcon` |
| `scissors` | `Scissors` | `ScissorsIcon` |
| `scissors-line-dashed` | `ScissorsLineDashed` | `ScissorsLineDashedIcon` |
| `scroll` | `Scroll` | `ScrollIcon` |
| `search` | `Search` | `SearchIcon` |
| `send` | `Send` | `SendIcon` |
| `send-horizontal` | `SendHorizontal` | `SendHorizontalIcon` |
| `settings` | `Settings` | `SettingsIcon` |
| `shapes` | `Shapes` | `ShapesIcon` |
| `share` | `Share` | `ShareIcon` |
| `share-2` | `Share2` | `Share2Icon` |
| `shield-check` | `ShieldCheck` | `ShieldCheckIcon` |
| `shopping-bag` | `ShoppingBag` | `ShoppingBagIcon` |
| `shopping-cart` | `ShoppingCart` | `ShoppingCartIcon` |
| `shrink` | `Shrink` | `ShrinkIcon` |
| `shuffle` | `Shuffle` | `ShuffleIcon` |
| `signal` | `Signal` | `SignalIcon` |
| `signal-high` | `SignalHigh` | `SignalHighIcon` |
| `signal-low` | `SignalLow` | `SignalLowIcon` |
| `signal-medium` | `SignalMedium` | `SignalMediumIcon` |
| `signal-zero` | `SignalZero` | `SignalZeroIcon` |
| `skip-back` | `SkipBack` | `SkipBackIcon` |
| `skip-forward` | `SkipForward` | `SkipForwardIcon` |
| `sliders-horizontal` | `SlidersHorizontal` | `SlidersHorizontalIcon` |
| `sliders-vertical` | `SlidersVertical` | `SlidersVerticalIcon` |
| `smartphone` | `Smartphone` | `SmartphoneIcon` |
| `snowflake` | `Snowflake` | `SnowflakeIcon` |
| `sparkle` | `Sparkle` | `SparkleIcon` |
| `sparkles` | `Sparkles` | `SparklesIcon` |
| `square-arrow-out-down-left` | `SquareArrowOutDownLeft` | `SquareArrowOutDownLeftIcon` |
| `square-arrow-out-down-right` | `SquareArrowOutDownRight` | `SquareArrowOutDownRightIcon` |
| `square-arrow-out-up-left` | `SquareArrowOutUpLeft` | `SquareArrowOutUpLeftIcon` |
| `square-arrow-out-up-right` | `SquareArrowOutUpRight` | `SquareArrowOutUpRightIcon` |
| `square-dashed-kanban` | `SquareDashedKanban` | `SquareDashedKanbanIcon` |
| `square-kanban` | `SquareKanban` | `SquareKanbanIcon` |
| `square-plus` | `SquarePlus` | `SquarePlusIcon` |
| `square-x` | `SquareX` | `SquareXIcon` |
| `star` | `Star` | `StarIcon` |
| `sun` | `Sun` | `SunIcon` |
| `sun-dim` | `SunDim` | `SunDimIcon` |
| `sun-medium` | `SunMedium` | `SunMediumIcon` |
| `sun-moon` | `SunMoon` | `SunMoonIcon` |
| `sunrise` | `Sunrise` | `SunriseIcon` |
| `sunset` | `Sunset` | `SunsetIcon` |
| `tag` | `Tag` | `TagIcon` |
| `terminal` | `Terminal` | `TerminalIcon` |
| `thermometer` | `Thermometer` | `ThermometerIcon` |
| `thumbs-down` | `ThumbsDown` | `ThumbsDownIcon` |
| `thumbs-up` | `ThumbsUp` | `ThumbsUpIcon` |
| `timer` | `Timer` | `TimerIcon` |
| `timer-off` | `TimerOff` | `TimerOffIcon` |
| `toggle-left` | `ToggleLeft` | `ToggleLeftIcon` |
| `toggle-right` | `ToggleRight` | `ToggleRightIcon` |
| `trash` | `Trash` | `TrashIcon` |
| `trash-2` | `Trash2` | `Trash2Icon` |
| `trending-down` | `TrendingDown` | `TrendingDownIcon` |
| `trending-up` | `TrendingUp` | `TrendingUpIcon` |
| `triangle-alert` | `TriangleAlert` | `TriangleAlertIcon` |
| `trophy` | `Trophy` | `TrophyIcon` |
| `type` | `Type` | `TypeIcon` |
| `umbrella` | `Umbrella` | `UmbrellaIcon` |
| `undo` | `Undo` | `UndoIcon` |
| `undo-2` | `Undo2` | `Undo2Icon` |
| `ungroup` | `Ungroup` | `UngroupIcon` |
| `unlink-2` | `Unlink2` | `Unlink2Icon` |
| `unplug` | `Unplug` | `UnplugIcon` |
| `upload` | `Upload` | `UploadIcon` |
| `user` | `User` | `UserIcon` |
| `user-cog` | `UserCog` | `UserCogIcon` |
| `user-round` | `UserRound` | `UserRoundIcon` |
| `user-round-cog` | `UserRoundCog` | `UserRoundCogIcon` |
| `users` | `Users` | `UsersIcon` |
| `users-round` | `UsersRound` | `UsersRoundIcon` |
| `volume-1` | `Volume1` | `Volume1Icon` |
| `volume-2` | `Volume2` | `Volume2Icon` |
| `volume-off` | `VolumeOff` | `VolumeOffIcon` |
| `volume-x` | `VolumeX` | `VolumeXIcon` |
| `wallet` | `Wallet` | `WalletIcon` |
| `wand-sparkles` | `WandSparkles` | `WandSparklesIcon` |
| `waves` | `Waves` | `WavesIcon` |
| `wifi` | `Wifi` | `WifiIcon` |
| `wifi-cog` | `WifiCog` | `WifiCogIcon` |
| `wifi-high` | `WifiHigh` | `WifiHighIcon` |
| `wifi-low` | `WifiLow` | `WifiLowIcon` |
| `wifi-off` | `WifiOff` | `WifiOffIcon` |
| `wifi-pen` | `WifiPen` | `WifiPenIcon` |
| `wifi-sync` | `WifiSync` | `WifiSyncIcon` |
| `wifi-zero` | `WifiZero` | `WifiZeroIcon` |
| `x` | `X` | `XIcon` |
| `zap` | `Zap` | `ZapIcon` |
| `zoom-in` | `ZoomIn` | `ZoomInIcon` |
| `zoom-out` | `ZoomOut` | `ZoomOutIcon` |
| `hugeicons-accessibility` | `HugeAccessibility` | `HugeAccessibilityIcon` |
| `hugeicons-activity-01` | `HugeActivity01` | `HugeActivity01Icon` |
| `hugeicons-add-01` | `HugeAdd01` | `HugeAdd01Icon` |
| `hugeicons-airplay` | `HugeAirplay` | `HugeAirplayIcon` |
| `hugeicons-alarm-clock` | `HugeAlarmClock` | `HugeAlarmClockIcon` |
| `hugeicons-arrow-down-01` | `HugeArrowDown01` | `HugeArrowDown01Icon` |
| `hugeicons-arrow-down-02` | `HugeArrowDown02` | `HugeArrowDown02Icon` |
| `hugeicons-arrow-left-01` | `HugeArrowLeft01` | `HugeArrowLeft01Icon` |
| `hugeicons-arrow-left-02` | `HugeArrowLeft02` | `HugeArrowLeft02Icon` |
| `hugeicons-arrow-right-01` | `HugeArrowRight01` | `HugeArrowRight01Icon` |
| `hugeicons-arrow-right-02` | `HugeArrowRight02` | `HugeArrowRight02Icon` |
| `hugeicons-arrow-up-01` | `HugeArrowUp01` | `HugeArrowUp01Icon` |
| `hugeicons-arrow-up-02` | `HugeArrowUp02` | `HugeArrowUp02Icon` |
| `hugeicons-arrow-up-down` | `HugeArrowUpDown` | `HugeArrowUpDownIcon` |
| `hugeicons-attachment-01` | `HugeAttachment01` | `HugeAttachment01Icon` |
| `hugeicons-audio-lines` | `HugeAudioLines` | `HugeAudioLinesIcon` |
| `hugeicons-axe` | `HugeAxe` | `HugeAxeIcon` |
| `hugeicons-badge-check` | `HugeBadgeCheck` | `HugeBadgeCheckIcon` |
| `hugeicons-battery-charging` | `HugeBatteryCharging` | `HugeBatteryChargingIcon` |
| `hugeicons-battery-full` | `HugeBatteryFull` | `HugeBatteryFullIcon` |
| `hugeicons-battery-low` | `HugeBatteryLow` | `HugeBatteryLowIcon` |
| `hugeicons-battery-medium-01` | `HugeBatteryMedium01` | `HugeBatteryMedium01Icon` |
| `hugeicons-bell-off` | `HugeBellOff` | `HugeBellOffIcon` |
| `hugeicons-bell-ring` | `HugeBellRing` | `HugeBellRingIcon` |
| `hugeicons-between-horizontal-end` | `HugeBetweenHorizontalEnd` | `HugeBetweenHorizontalEndIcon` |
| `hugeicons-between-horizontal-start` | `HugeBetweenHorizontalStart` | `HugeBetweenHorizontalStartIcon` |
| `hugeicons-between-vertical-end` | `HugeBetweenVerticalEnd` | `HugeBetweenVerticalEndIcon` |
| `hugeicons-between-vertical-start` | `HugeBetweenVerticalStart` | `HugeBetweenVerticalStartIcon` |
| `hugeicons-binary` | `HugeBinary` | `HugeBinaryIcon` |
| `hugeicons-blend` | `HugeBlend` | `HugeBlendIcon` |
| `hugeicons-blocks` | `HugeBlocks` | `HugeBlocksIcon` |
| `hugeicons-bluetooth` | `HugeBluetooth` | `HugeBluetoothIcon` |
| `hugeicons-bookmark` | `HugeBookmark` | `HugeBookmarkIcon` |
| `hugeicons-bookmark-check` | `HugeBookmarkCheck` | `HugeBookmarkCheckIcon` |
| `hugeicons-bookmark-plus` | `HugeBookmarkPlus` | `HugeBookmarkPlusIcon` |
| `hugeicons-bot` | `HugeBot` | `HugeBotIcon` |
| `hugeicons-bot-message-square` | `HugeBotMessageSquare` | `HugeBotMessageSquareIcon` |
| `hugeicons-bot-off` | `HugeBotOff` | `HugeBotOffIcon` |
| `hugeicons-brush` | `HugeBrush` | `HugeBrushIcon` |
| `hugeicons-brush-cleaning` | `HugeBrushCleaning` | `HugeBrushCleaningIcon` |
| `hugeicons-calendar` | `HugeCalendar` | `HugeCalendarIcon` |
| `hugeicons-calendar-check` | `HugeCalendarCheck` | `HugeCalendarCheckIcon` |
| `hugeicons-calendar-clock` | `HugeCalendarClock` | `HugeCalendarClockIcon` |
| `hugeicons-calendar-plus` | `HugeCalendarPlus` | `HugeCalendarPlusIcon` |
| `hugeicons-camera` | `HugeCamera` | `HugeCameraIcon` |
| `hugeicons-cancel-01` | `HugeCancel01` | `HugeCancel01Icon` |
| `hugeicons-cast` | `HugeCast` | `HugeCastIcon` |
| `hugeicons-cctv` | `HugeCctv` | `HugeCctvIcon` |
| `hugeicons-chart-bar-decreasing` | `HugeChartBarDecreasing` | `HugeChartBarDecreasingIcon` |
| `hugeicons-chart-bar-increasing` | `HugeChartBarIncreasing` | `HugeChartBarIncreasingIcon` |
| `hugeicons-chart-column` | `HugeChartColumn` | `HugeChartColumnIcon` |
| `hugeicons-chart-column-decreasing` | `HugeChartColumnDecreasing` | `HugeChartColumnDecreasingIcon` |
| `hugeicons-chart-column-increasing` | `HugeChartColumnIncreasing` | `HugeChartColumnIncreasingIcon` |
| `hugeicons-chart-line` | `HugeChartLine` | `HugeChartLineIcon` |
| `hugeicons-chart-no-axes-column` | `HugeChartNoAxesColumn` | `HugeChartNoAxesColumnIcon` |
| `hugeicons-chart-no-axes-column-decreasing` | `HugeChartNoAxesColumnDecreasing` | `HugeChartNoAxesColumnDecreasingIcon` |
| `hugeicons-chart-no-axes-column-increasing` | `HugeChartNoAxesColumnIncreasing` | `HugeChartNoAxesColumnIncreasingIcon` |
| `hugeicons-chart-scatter` | `HugeChartScatter` | `HugeChartScatterIcon` |
| `hugeicons-chart-spline` | `HugeChartSpline` | `HugeChartSplineIcon` |
| `hugeicons-check` | `HugeCheck` | `HugeCheckIcon` |
| `hugeicons-check-check` | `HugeCheckCheck` | `HugeCheckCheckIcon` |
| `hugeicons-check-line` | `HugeCheckLine` | `HugeCheckLineIcon` |
| `hugeicons-checkmark-circle-02` | `HugeCheckmarkCircle02` | `HugeCheckmarkCircle02Icon` |
| `hugeicons-cherry` | `HugeCherry` | `HugeCherryIcon` |
| `hugeicons-circle-check-big` | `HugeCircleCheckBig` | `HugeCircleCheckBigIcon` |
| `hugeicons-circle-plus` | `HugeCirclePlus` | `HugeCirclePlusIcon` |
| `hugeicons-circle-question-mark` | `HugeCircleQuestionMark` | `HugeCircleQuestionMarkIcon` |
| `hugeicons-circle-x` | `HugeCircleX` | `HugeCircleXIcon` |
| `hugeicons-circuit-board` | `HugeCircuitBoard` | `HugeCircuitBoardIcon` |
| `hugeicons-clapperboard` | `HugeClapperboard` | `HugeClapperboardIcon` |
| `hugeicons-clipboard` | `HugeClipboard` | `HugeClipboardIcon` |
| `hugeicons-clipboard-check` | `HugeClipboardCheck` | `HugeClipboardCheckIcon` |
| `hugeicons-clipboard-list` | `HugeClipboardList` | `HugeClipboardListIcon` |
| `hugeicons-clock-01` | `HugeClock01` | `HugeClock01Icon` |
| `hugeicons-clock-02` | `HugeClock02` | `HugeClock02Icon` |
| `hugeicons-clock-03` | `HugeClock03` | `HugeClock03Icon` |
| `hugeicons-clock-04` | `HugeClock04` | `HugeClock04Icon` |
| `hugeicons-clock-05` | `HugeClock05` | `HugeClock05Icon` |
| `hugeicons-clock-add` | `HugeClockAdd` | `HugeClockAddIcon` |
| `hugeicons-clock-alert` | `HugeClockAlert` | `HugeClockAlertIcon` |
| `hugeicons-clock-arrow-down` | `HugeClockArrowDown` | `HugeClockArrowDownIcon` |
| `hugeicons-clock-arrow-up` | `HugeClockArrowUp` | `HugeClockArrowUpIcon` |
| `hugeicons-clock-check` | `HugeClockCheck` | `HugeClockCheckIcon` |
| `hugeicons-clock-fading` | `HugeClockFading` | `HugeClockFadingIcon` |
| `hugeicons-clock-hour-1` | `HugeClockHour1` | `HugeClockHour1Icon` |
| `hugeicons-clock-hour-10` | `HugeClockHour10` | `HugeClockHour10Icon` |
| `hugeicons-clock-hour-11` | `HugeClockHour11` | `HugeClockHour11Icon` |
| `hugeicons-clock-hour-12` | `HugeClockHour12` | `HugeClockHour12Icon` |
| `hugeicons-clock-hour-2` | `HugeClockHour2` | `HugeClockHour2Icon` |
| `hugeicons-clock-hour-3` | `HugeClockHour3` | `HugeClockHour3Icon` |
| `hugeicons-clock-hour-4` | `HugeClockHour4` | `HugeClockHour4Icon` |
| `hugeicons-clock-hour-5` | `HugeClockHour5` | `HugeClockHour5Icon` |
| `hugeicons-clock-hour-6` | `HugeClockHour6` | `HugeClockHour6Icon` |
| `hugeicons-clock-hour-7` | `HugeClockHour7` | `HugeClockHour7Icon` |
| `hugeicons-clock-hour-8` | `HugeClockHour8` | `HugeClockHour8Icon` |
| `hugeicons-clock-hour-9` | `HugeClockHour9` | `HugeClockHour9Icon` |
| `hugeicons-clock-plus` | `HugeClockPlus` | `HugeClockPlusIcon` |
| `hugeicons-cloud-download` | `HugeCloudDownload` | `HugeCloudDownloadIcon` |
| `hugeicons-cloud-drizzle` | `HugeCloudDrizzle` | `HugeCloudDrizzleIcon` |
| `hugeicons-cloud-hail` | `HugeCloudHail` | `HugeCloudHailIcon` |
| `hugeicons-cloud-lightning` | `HugeCloudLightning` | `HugeCloudLightningIcon` |
| `hugeicons-cloud-moon-rain` | `HugeCloudMoonRain` | `HugeCloudMoonRainIcon` |
| `hugeicons-cloud-rain` | `HugeCloudRain` | `HugeCloudRainIcon` |
| `hugeicons-cloud-rain-wind` | `HugeCloudRainWind` | `HugeCloudRainWindIcon` |
| `hugeicons-cloud-snow` | `HugeCloudSnow` | `HugeCloudSnowIcon` |
| `hugeicons-cloud-sun-rain` | `HugeCloudSunRain` | `HugeCloudSunRainIcon` |
| `hugeicons-cloud-upload` | `HugeCloudUpload` | `HugeCloudUploadIcon` |
| `hugeicons-coffee-02` | `HugeCoffee02` | `HugeCoffee02Icon` |
| `hugeicons-cog` | `HugeCog` | `HugeCogIcon` |
| `hugeicons-compass` | `HugeCompass` | `HugeCompassIcon` |
| `hugeicons-computer-terminal-01` | `HugeComputerTerminal01` | `HugeComputerTerminal01Icon` |
| `hugeicons-contrast` | `HugeContrast` | `HugeContrastIcon` |
| `hugeicons-copy-01` | `HugeCopy01` | `HugeCopy01Icon` |
| `hugeicons-credit-card` | `HugeCreditCard` | `HugeCreditCardIcon` |
| `hugeicons-crop` | `HugeCrop` | `HugeCropIcon` |
| `hugeicons-cross` | `HugeCross` | `HugeCrossIcon` |
| `hugeicons-crown` | `HugeCrown` | `HugeCrownIcon` |
| `hugeicons-delete-02` | `HugeDelete02` | `HugeDelete02Icon` |
| `hugeicons-disc-3` | `HugeDisc3` | `HugeDisc3Icon` |
| `hugeicons-download-01` | `HugeDownload01` | `HugeDownload01Icon` |
| `hugeicons-download-04` | `HugeDownload04` | `HugeDownload04Icon` |
| `hugeicons-droplet` | `HugeDroplet` | `HugeDropletIcon` |
| `hugeicons-equal-not` | `HugeEqualNot` | `HugeEqualNotIcon` |
| `hugeicons-ev-charger` | `HugeEvCharger` | `HugeEvChargerIcon` |
| `hugeicons-expand` | `HugeExpand` | `HugeExpandIcon` |
| `hugeicons-eye-closed` | `HugeEyeClosed` | `HugeEyeClosedIcon` |
| `hugeicons-eye-off` | `HugeEyeOff` | `HugeEyeOffIcon` |
| `hugeicons-fan` | `HugeFan` | `HugeFanIcon` |
| `hugeicons-fast-forward` | `HugeFastForward` | `HugeFastForwardIcon` |
| `hugeicons-favourite` | `HugeFavourite` | `HugeFavouriteIcon` |
| `hugeicons-file-check` | `HugeFileCheck` | `HugeFileCheckIcon` |
| `hugeicons-file-clock` | `HugeFileClock` | `HugeFileClockIcon` |
| `hugeicons-file-plus` | `HugeFilePlus` | `HugeFilePlusIcon` |
| `hugeicons-file-sliders` | `HugeFileSliders` | `HugeFileSlidersIcon` |
| `hugeicons-file-x` | `HugeFileX` | `HugeFileXIcon` |
| `hugeicons-filter-horizontal` | `HugeFilterHorizontal` | `HugeFilterHorizontalIcon` |
| `hugeicons-finger-print` | `HugeFingerPrint` | `HugeFingerPrintIcon` |
| `hugeicons-flag` | `HugeFlag` | `HugeFlagIcon` |
| `hugeicons-flame` | `HugeFlame` | `HugeFlameIcon` |
| `hugeicons-flash` | `HugeFlash` | `HugeFlashIcon` |
| `hugeicons-folder-clock` | `HugeFolderClock` | `HugeFolderClockIcon` |
| `hugeicons-folder-open` | `HugeFolderOpen` | `HugeFolderOpenIcon` |
| `hugeicons-forklift` | `HugeForklift` | `HugeForkliftIcon` |
| `hugeicons-frame` | `HugeFrame` | `HugeFrameIcon` |
| `hugeicons-gallery-horizontal` | `HugeGalleryHorizontal` | `HugeGalleryHorizontalIcon` |
| `hugeicons-gallery-horizontal-end` | `HugeGalleryHorizontalEnd` | `HugeGalleryHorizontalEndIcon` |
| `hugeicons-gallery-vertical` | `HugeGalleryVertical` | `HugeGalleryVerticalIcon` |
| `hugeicons-gallery-vertical-end` | `HugeGalleryVerticalEnd` | `HugeGalleryVerticalEndIcon` |
| `hugeicons-gauge` | `HugeGauge` | `HugeGaugeIcon` |
| `hugeicons-gavel` | `HugeGavel` | `HugeGavelIcon` |
| `hugeicons-ghost` | `HugeGhost` | `HugeGhostIcon` |
| `hugeicons-gift` | `HugeGift` | `HugeGiftIcon` |
| `hugeicons-globe-02` | `HugeGlobe02` | `HugeGlobe02Icon` |
| `hugeicons-hammer` | `HugeHammer` | `HugeHammerIcon` |
| `hugeicons-headphones` | `HugeHeadphones` | `HugeHeadphonesIcon` |
| `hugeicons-home-03` | `HugeHome03` | `HugeHome03Icon` |
| `hugeicons-hourglass` | `HugeHourglass` | `HugeHourglassIcon` |
| `hugeicons-house-wifi` | `HugeHouseWifi` | `HugeHouseWifiIcon` |
| `hugeicons-infinity` | `HugeInfinity` | `HugeInfinityIcon` |
| `hugeicons-info` | `HugeInfo` | `HugeInfoIcon` |
| `hugeicons-kanban` | `HugeKanban` | `HugeKanbanIcon` |
| `hugeicons-key-01` | `HugeKey01` | `HugeKey01Icon` |
| `hugeicons-key-round` | `HugeKeyRound` | `HugeKeyRoundIcon` |
| `hugeicons-layers-01` | `HugeLayers01` | `HugeLayers01Icon` |
| `hugeicons-layout-dashboard` | `HugeLayoutDashboard` | `HugeLayoutDashboardIcon` |
| `hugeicons-leaf` | `HugeLeaf` | `HugeLeafIcon` |
| `hugeicons-lightbulb` | `HugeLightbulb` | `HugeLightbulbIcon` |
| `hugeicons-lightbulb-off` | `HugeLightbulbOff` | `HugeLightbulbOffIcon` |
| `hugeicons-link-01` | `HugeLink01` | `HugeLink01Icon` |
| `hugeicons-link-square-02` | `HugeLinkSquare02` | `HugeLinkSquare02Icon` |
| `hugeicons-list` | `HugeList` | `HugeListIcon` |
| `hugeicons-loading-01` | `HugeLoading01` | `HugeLoading01Icon` |
| `hugeicons-loading-02` | `HugeLoading02` | `HugeLoading02Icon` |
| `hugeicons-loading-03` | `HugeLoading03` | `HugeLoading03Icon` |
| `hugeicons-location-01` | `HugeLocation01` | `HugeLocation01Icon` |
| `hugeicons-lock-keyhole` | `HugeLockKeyhole` | `HugeLockKeyholeIcon` |
| `hugeicons-lock-keyhole-open` | `HugeLockKeyholeOpen` | `HugeLockKeyholeOpenIcon` |
| `hugeicons-login-01` | `HugeLogin01` | `HugeLogin01Icon` |
| `hugeicons-logout-01` | `HugeLogout01` | `HugeLogout01Icon` |
| `hugeicons-mail-01` | `HugeMail01` | `HugeMail01Icon` |
| `hugeicons-mail-check` | `HugeMailCheck` | `HugeMailCheckIcon` |
| `hugeicons-mail-open` | `HugeMailOpen` | `HugeMailOpenIcon` |
| `hugeicons-map-pin-off` | `HugeMapPinOff` | `HugeMapPinOffIcon` |
| `hugeicons-maximize-01` | `HugeMaximize01` | `HugeMaximize01Icon` |
| `hugeicons-megaphone` | `HugeMegaphone` | `HugeMegaphoneIcon` |
| `hugeicons-menu-01` | `HugeMenu01` | `HugeMenu01Icon` |
| `hugeicons-message-01` | `HugeMessage01` | `HugeMessage01Icon` |
| `hugeicons-message-circle` | `HugeMessageCircle` | `HugeMessageCircleIcon` |
| `hugeicons-message-circle-code` | `HugeMessageCircleCode` | `HugeMessageCircleCodeIcon` |
| `hugeicons-message-circle-dashed` | `HugeMessageCircleDashed` | `HugeMessageCircleDashedIcon` |
| `hugeicons-message-circle-heart` | `HugeMessageCircleHeart` | `HugeMessageCircleHeartIcon` |
| `hugeicons-message-circle-more` | `HugeMessageCircleMore` | `HugeMessageCircleMoreIcon` |
| `hugeicons-message-circle-off` | `HugeMessageCircleOff` | `HugeMessageCircleOffIcon` |
| `hugeicons-message-circle-plus` | `HugeMessageCirclePlus` | `HugeMessageCirclePlusIcon` |
| `hugeicons-message-circle-warning` | `HugeMessageCircleWarning` | `HugeMessageCircleWarningIcon` |
| `hugeicons-message-circle-x` | `HugeMessageCircleX` | `HugeMessageCircleXIcon` |
| `hugeicons-message-square-code` | `HugeMessageSquareCode` | `HugeMessageSquareCodeIcon` |
| `hugeicons-message-square-dashed` | `HugeMessageSquareDashed` | `HugeMessageSquareDashedIcon` |
| `hugeicons-message-square-diff` | `HugeMessageSquareDiff` | `HugeMessageSquareDiffIcon` |
| `hugeicons-message-square-dot` | `HugeMessageSquareDot` | `HugeMessageSquareDotIcon` |
| `hugeicons-message-square-heart` | `HugeMessageSquareHeart` | `HugeMessageSquareHeartIcon` |
| `hugeicons-message-square-more` | `HugeMessageSquareMore` | `HugeMessageSquareMoreIcon` |
| `hugeicons-message-square-off` | `HugeMessageSquareOff` | `HugeMessageSquareOffIcon` |
| `hugeicons-message-square-plus` | `HugeMessageSquarePlus` | `HugeMessageSquarePlusIcon` |
| `hugeicons-message-square-quote` | `HugeMessageSquareQuote` | `HugeMessageSquareQuoteIcon` |
| `hugeicons-message-square-share` | `HugeMessageSquareShare` | `HugeMessageSquareShareIcon` |
| `hugeicons-message-square-text` | `HugeMessageSquareText` | `HugeMessageSquareTextIcon` |
| `hugeicons-message-square-warning` | `HugeMessageSquareWarning` | `HugeMessageSquareWarningIcon` |
| `hugeicons-message-square-x` | `HugeMessageSquareX` | `HugeMessageSquareXIcon` |
| `hugeicons-mic` | `HugeMic` | `HugeMicIcon` |
| `hugeicons-mic-off` | `HugeMicOff` | `HugeMicOffIcon` |
| `hugeicons-minimize-01` | `HugeMinimize01` | `HugeMinimize01Icon` |
| `hugeicons-minus-sign` | `HugeMinusSign` | `HugeMinusSignIcon` |
| `hugeicons-moon-02` | `HugeMoon02` | `HugeMoon02Icon` |
| `hugeicons-moon-star` | `HugeMoonStar` | `HugeMoonStarIcon` |
| `hugeicons-more-horizontal` | `HugeMoreHorizontal` | `HugeMoreHorizontalIcon` |
| `hugeicons-more-vertical` | `HugeMoreVertical` | `HugeMoreVerticalIcon` |
| `hugeicons-move-down` | `HugeMoveDown` | `HugeMoveDownIcon` |
| `hugeicons-move-left` | `HugeMoveLeft` | `HugeMoveLeftIcon` |
| `hugeicons-move-right` | `HugeMoveRight` | `HugeMoveRightIcon` |
| `hugeicons-move-up` | `HugeMoveUp` | `HugeMoveUpIcon` |
| `hugeicons-music-3` | `HugeMusic3` | `HugeMusic3Icon` |
| `hugeicons-nfc` | `HugeNfc` | `HugeNfcIcon` |
| `hugeicons-notification-01` | `HugeNotification01` | `HugeNotification01Icon` |
| `hugeicons-octagon-alert` | `HugeOctagonAlert` | `HugeOctagonAlertIcon` |
| `hugeicons-orbit` | `HugeOrbit` | `HugeOrbitIcon` |
| `hugeicons-paintbrush` | `HugePaintbrush` | `HugePaintbrushIcon` |
| `hugeicons-panel-bottom` | `HugePanelBottom` | `HugePanelBottomIcon` |
| `hugeicons-panel-bottom-close` | `HugePanelBottomClose` | `HugePanelBottomCloseIcon` |
| `hugeicons-panel-bottom-open` | `HugePanelBottomOpen` | `HugePanelBottomOpenIcon` |
| `hugeicons-panel-left` | `HugePanelLeft` | `HugePanelLeftIcon` |
| `hugeicons-panel-left-close` | `HugePanelLeftClose` | `HugePanelLeftCloseIcon` |
| `hugeicons-panel-left-open` | `HugePanelLeftOpen` | `HugePanelLeftOpenIcon` |
| `hugeicons-panel-right` | `HugePanelRight` | `HugePanelRightIcon` |
| `hugeicons-panel-right-close` | `HugePanelRightClose` | `HugePanelRightCloseIcon` |
| `hugeicons-panel-right-open` | `HugePanelRightOpen` | `HugePanelRightOpenIcon` |
| `hugeicons-panel-top` | `HugePanelTop` | `HugePanelTopIcon` |
| `hugeicons-panel-top-close` | `HugePanelTopClose` | `HugePanelTopCloseIcon` |
| `hugeicons-panel-top-open` | `HugePanelTopOpen` | `HugePanelTopOpenIcon` |
| `hugeicons-party-popper` | `HugePartyPopper` | `HugePartyPopperIcon` |
| `hugeicons-pause` | `HugePause` | `HugePauseIcon` |
| `hugeicons-pencil-edit-02` | `HugePencilEdit02` | `HugePencilEdit02Icon` |
| `hugeicons-phone` | `HugePhone` | `HugePhoneIcon` |
| `hugeicons-phone-call` | `HugePhoneCall` | `HugePhoneCallIcon` |
| `hugeicons-phone-incoming` | `HugePhoneIncoming` | `HugePhoneIncomingIcon` |
| `hugeicons-phone-outgoing` | `HugePhoneOutgoing` | `HugePhoneOutgoingIcon` |
| `hugeicons-pickaxe` | `HugePickaxe` | `HugePickaxeIcon` |
| `hugeicons-pin` | `HugePin` | `HugePinIcon` |
| `hugeicons-pin-off` | `HugePinOff` | `HugePinOffIcon` |
| `hugeicons-plane-takeoff` | `HugePlaneTakeoff` | `HugePlaneTakeoffIcon` |
| `hugeicons-play` | `HugePlay` | `HugePlayIcon` |
| `hugeicons-plug-zap` | `HugePlugZap` | `HugePlugZapIcon` |
| `hugeicons-plus-sign` | `HugePlusSign` | `HugePlusSignIcon` |
| `hugeicons-power` | `HugePower` | `HugePowerIcon` |
| `hugeicons-preference-horizontal` | `HugePreferenceHorizontal` | `HugePreferenceHorizontalIcon` |
| `hugeicons-preference-vertical` | `HugePreferenceVertical` | `HugePreferenceVerticalIcon` |
| `hugeicons-printer` | `HugePrinter` | `HugePrinterIcon` |
| `hugeicons-radio` | `HugeRadio` | `HugeRadioIcon` |
| `hugeicons-radio-tower` | `HugeRadioTower` | `HugeRadioTowerIcon` |
| `hugeicons-redo-02` | `HugeRedo02` | `HugeRedo02Icon` |
| `hugeicons-refresh` | `HugeRefresh` | `HugeRefreshIcon` |
| `hugeicons-refresh-ccw` | `HugeRefreshCcw` | `HugeRefreshCcwIcon` |
| `hugeicons-refresh-ccw-dot` | `HugeRefreshCcwDot` | `HugeRefreshCcwDotIcon` |
| `hugeicons-refresh-cw-off` | `HugeRefreshCwOff` | `HugeRefreshCwOffIcon` |
| `hugeicons-repeat` | `HugeRepeat` | `HugeRepeatIcon` |
| `hugeicons-reply` | `HugeReply` | `HugeReplyIcon` |
| `hugeicons-rewind` | `HugeRewind` | `HugeRewindIcon` |
| `hugeicons-rocket-01` | `HugeRocket01` | `HugeRocket01Icon` |
| `hugeicons-rotate-ccw` | `HugeRotateCcw` | `HugeRotateCcwIcon` |
| `hugeicons-rotate-ccw-key` | `HugeRotateCcwKey` | `HugeRotateCcwKeyIcon` |
| `hugeicons-rotate-clockwise` | `HugeRotateClockwise` | `HugeRotateClockwiseIcon` |
| `hugeicons-rotate-left-01` | `HugeRotateLeft01` | `HugeRotateLeft01Icon` |
| `hugeicons-rotate-right-01` | `HugeRotateRight01` | `HugeRotateRight01Icon` |
| `hugeicons-route` | `HugeRoute` | `HugeRouteIcon` |
| `hugeicons-router` | `HugeRouter` | `HugeRouterIcon` |
| `hugeicons-save` | `HugeSave` | `HugeSaveIcon` |
| `hugeicons-scissors` | `HugeScissors` | `HugeScissorsIcon` |
| `hugeicons-scissors-line-dashed` | `HugeScissorsLineDashed` | `HugeScissorsLineDashedIcon` |
| `hugeicons-search-01` | `HugeSearch01` | `HugeSearch01Icon` |
| `hugeicons-send-horizontal` | `HugeSendHorizontal` | `HugeSendHorizontalIcon` |
| `hugeicons-sent` | `HugeSent` | `HugeSentIcon` |
| `hugeicons-settings-02` | `HugeSettings02` | `HugeSettings02Icon` |
| `hugeicons-settings-04` | `HugeSettings04` | `HugeSettings04Icon` |
| `hugeicons-settings-05` | `HugeSettings05` | `HugeSettings05Icon` |
| `hugeicons-share-03` | `HugeShare03` | `HugeShare03Icon` |
| `hugeicons-share-08` | `HugeShare08` | `HugeShare08Icon` |
| `hugeicons-shield-check` | `HugeShieldCheck` | `HugeShieldCheckIcon` |
| `hugeicons-shopping-bag` | `HugeShoppingBag` | `HugeShoppingBagIcon` |
| `hugeicons-shopping-cart` | `HugeShoppingCart` | `HugeShoppingCartIcon` |
| `hugeicons-shrink` | `HugeShrink` | `HugeShrinkIcon` |
| `hugeicons-shuffle` | `HugeShuffle` | `HugeShuffleIcon` |
| `hugeicons-signal-full-01` | `HugeSignalFull01` | `HugeSignalFull01Icon` |
| `hugeicons-signal-high` | `HugeSignalHigh` | `HugeSignalHighIcon` |
| `hugeicons-signal-low` | `HugeSignalLow` | `HugeSignalLowIcon` |
| `hugeicons-signal-medium` | `HugeSignalMedium` | `HugeSignalMediumIcon` |
| `hugeicons-signal-zero` | `HugeSignalZero` | `HugeSignalZeroIcon` |
| `hugeicons-skip-back` | `HugeSkipBack` | `HugeSkipBackIcon` |
| `hugeicons-skip-forward` | `HugeSkipForward` | `HugeSkipForwardIcon` |
| `hugeicons-sliders-horizontal` | `HugeSlidersHorizontal` | `HugeSlidersHorizontalIcon` |
| `hugeicons-sliders-vertical` | `HugeSlidersVertical` | `HugeSlidersVerticalIcon` |
| `hugeicons-snowflake` | `HugeSnowflake` | `HugeSnowflakeIcon` |
| `hugeicons-sparkle` | `HugeSparkle` | `HugeSparkleIcon` |
| `hugeicons-sparkles` | `HugeSparkles` | `HugeSparklesIcon` |
| `hugeicons-square-arrow-out-down-left` | `HugeSquareArrowOutDownLeft` | `HugeSquareArrowOutDownLeftIcon` |
| `hugeicons-square-arrow-out-down-right` | `HugeSquareArrowOutDownRight` | `HugeSquareArrowOutDownRightIcon` |
| `hugeicons-square-arrow-out-up-left` | `HugeSquareArrowOutUpLeft` | `HugeSquareArrowOutUpLeftIcon` |
| `hugeicons-square-arrow-out-up-right` | `HugeSquareArrowOutUpRight` | `HugeSquareArrowOutUpRightIcon` |
| `hugeicons-square-dashed-kanban` | `HugeSquareDashedKanban` | `HugeSquareDashedKanbanIcon` |
| `hugeicons-square-kanban` | `HugeSquareKanban` | `HugeSquareKanbanIcon` |
| `hugeicons-square-lock-02` | `HugeSquareLock02` | `HugeSquareLock02Icon` |
| `hugeicons-square-plus` | `HugeSquarePlus` | `HugeSquarePlusIcon` |
| `hugeicons-square-unlock-02` | `HugeSquareUnlock02` | `HugeSquareUnlock02Icon` |
| `hugeicons-square-x` | `HugeSquareX` | `HugeSquareXIcon` |
| `hugeicons-star` | `HugeStar` | `HugeStarIcon` |
| `hugeicons-sun-03` | `HugeSun03` | `HugeSun03Icon` |
| `hugeicons-sun-dim` | `HugeSunDim` | `HugeSunDimIcon` |
| `hugeicons-sun-medium` | `HugeSunMedium` | `HugeSunMediumIcon` |
| `hugeicons-sun-moon` | `HugeSunMoon` | `HugeSunMoonIcon` |
| `hugeicons-sunrise` | `HugeSunrise` | `HugeSunriseIcon` |
| `hugeicons-sunset` | `HugeSunset` | `HugeSunsetIcon` |
| `hugeicons-tag` | `HugeTag` | `HugeTagIcon` |
| `hugeicons-target-01` | `HugeTarget01` | `HugeTarget01Icon` |
| `hugeicons-temperature` | `HugeTemperature` | `HugeTemperatureIcon` |
| `hugeicons-thumbs-down` | `HugeThumbsDown` | `HugeThumbsDownIcon` |
| `hugeicons-thumbs-up` | `HugeThumbsUp` | `HugeThumbsUpIcon` |
| `hugeicons-timer` | `HugeTimer` | `HugeTimerIcon` |
| `hugeicons-timer-off` | `HugeTimerOff` | `HugeTimerOffIcon` |
| `hugeicons-toggle-left` | `HugeToggleLeft` | `HugeToggleLeftIcon` |
| `hugeicons-toggle-right` | `HugeToggleRight` | `HugeToggleRightIcon` |
| `hugeicons-trash` | `HugeTrash` | `HugeTrashIcon` |
| `hugeicons-trending-down` | `HugeTrendingDown` | `HugeTrendingDownIcon` |
| `hugeicons-trending-up` | `HugeTrendingUp` | `HugeTrendingUpIcon` |
| `hugeicons-triangle-alert` | `HugeTriangleAlert` | `HugeTriangleAlertIcon` |
| `hugeicons-trophy` | `HugeTrophy` | `HugeTrophyIcon` |
| `hugeicons-umbrella` | `HugeUmbrella` | `HugeUmbrellaIcon` |
| `hugeicons-undo-02` | `HugeUndo02` | `HugeUndo02Icon` |
| `hugeicons-unplug` | `HugeUnplug` | `HugeUnplugIcon` |
| `hugeicons-upload-01` | `HugeUpload01` | `HugeUpload01Icon` |
| `hugeicons-upload-04` | `HugeUpload04` | `HugeUpload04Icon` |
| `hugeicons-user` | `HugeUser` | `HugeUserIcon` |
| `hugeicons-user-round` | `HugeUserRound` | `HugeUserRoundIcon` |
| `hugeicons-users` | `HugeUsers` | `HugeUsersIcon` |
| `hugeicons-users-round` | `HugeUsersRound` | `HugeUsersRoundIcon` |
| `hugeicons-view` | `HugeView` | `HugeViewIcon` |
| `hugeicons-volume-01` | `HugeVolume01` | `HugeVolume01Icon` |
| `hugeicons-volume-high` | `HugeVolumeHigh` | `HugeVolumeHighIcon` |
| `hugeicons-volume-mute-01` | `HugeVolumeMute01` | `HugeVolumeMute01Icon` |
| `hugeicons-volume-off` | `HugeVolumeOff` | `HugeVolumeOffIcon` |
| `hugeicons-volume-x` | `HugeVolumeX` | `HugeVolumeXIcon` |
| `hugeicons-wallet` | `HugeWallet` | `HugeWalletIcon` |
| `hugeicons-wand-sparkles` | `HugeWandSparkles` | `HugeWandSparklesIcon` |
| `hugeicons-waves` | `HugeWaves` | `HugeWavesIcon` |
| `hugeicons-wifi-01` | `HugeWifi01` | `HugeWifi01Icon` |
| `hugeicons-wifi-02` | `HugeWifi02` | `HugeWifi02Icon` |
| `hugeicons-wifi-circle` | `HugeWifiCircle` | `HugeWifiCircleIcon` |
| `hugeicons-wifi-cog` | `HugeWifiCog` | `HugeWifiCogIcon` |
| `hugeicons-wifi-connected-01` | `HugeWifiConnected01` | `HugeWifiConnected01Icon` |
| `hugeicons-wifi-connected-02` | `HugeWifiConnected02` | `HugeWifiConnected02Icon` |
| `hugeicons-wifi-connected-03` | `HugeWifiConnected03` | `HugeWifiConnected03Icon` |
| `hugeicons-wifi-disconnected-01` | `HugeWifiDisconnected01` | `HugeWifiDisconnected01Icon` |
| `hugeicons-wifi-disconnected-02` | `HugeWifiDisconnected02` | `HugeWifiDisconnected02Icon` |
| `hugeicons-wifi-disconnected-03` | `HugeWifiDisconnected03` | `HugeWifiDisconnected03Icon` |
| `hugeicons-wifi-disconnected-04` | `HugeWifiDisconnected04` | `HugeWifiDisconnected04Icon` |
| `hugeicons-wifi-error-01` | `HugeWifiError01` | `HugeWifiError01Icon` |
| `hugeicons-wifi-error-02` | `HugeWifiError02` | `HugeWifiError02Icon` |
| `hugeicons-wifi-full-signal` | `HugeWifiFullSignal` | `HugeWifiFullSignalIcon` |
| `hugeicons-wifi-high` | `HugeWifiHigh` | `HugeWifiHighIcon` |
| `hugeicons-wifi-location` | `HugeWifiLocation` | `HugeWifiLocationIcon` |
| `hugeicons-wifi-lock` | `HugeWifiLock` | `HugeWifiLockIcon` |
| `hugeicons-wifi-low` | `HugeWifiLow` | `HugeWifiLowIcon` |
| `hugeicons-wifi-low-signal` | `HugeWifiLowSignal` | `HugeWifiLowSignalIcon` |
| `hugeicons-wifi-medium-signal` | `HugeWifiMediumSignal` | `HugeWifiMediumSignalIcon` |
| `hugeicons-wifi-off-01` | `HugeWifiOff01` | `HugeWifiOff01Icon` |
| `hugeicons-wifi-off-02` | `HugeWifiOff02` | `HugeWifiOff02Icon` |
| `hugeicons-wifi-pen` | `HugeWifiPen` | `HugeWifiPenIcon` |
| `hugeicons-wifi-square` | `HugeWifiSquare` | `HugeWifiSquareIcon` |
| `hugeicons-wifi-sync` | `HugeWifiSync` | `HugeWifiSyncIcon` |
| `hugeicons-wifi-unlock` | `HugeWifiUnlock` | `HugeWifiUnlockIcon` |
| `hugeicons-wifi-zero` | `HugeWifiZero` | `HugeWifiZeroIcon` |
| `hugeicons-zoom-in` | `HugeZoomIn` | `HugeZoomInIcon` |
| `hugeicons-zoom-out` | `HugeZoomOut` | `HugeZoomOutIcon` |

## Buttons and accessibility

```tsx
import { Button } from '@zero/framework/react';
import { Plus } from '@zero/framework/icons';

export function CreateAction({ create }: { create: () => void }) {
  return <Button onClick={create}><Plus aria-hidden="true" /> Create</Button>;
}
```

Button supplies hover and tap animation. Icons inherit `currentColor`. Use
token-based text classes and an intentional size. Standalone icons default to
28 px. Button utility classes can override SVG sizing. Give icon-only controls
an accessible name and hide decorative icons from assistive technology.

See [animation](./icon-animation.md) for variants and [registry](./icon-registry.md)
for validating dynamic names.

## Refreshing the catalog in the Zero repository

Review the source revision, both families and their licenses in
[third-party notices](../../../THIRD_PARTY_NOTICES.md). Update the pinned
revision in `scripts/sync-animate-icons.ts`. Use a clean upstream checkout
and a matching saved copy of the published registry.

```sh
bun scripts/sync-animate-icons.ts /path/to/animate-ui /path/to/registry.json
bun test ./src/components/animate-ui/icons/ ./src/add/copy.test.ts
bun run typecheck
```

The generator checks the inventory and preserves existing keys and exports.
Review any variant changes for compatibility. Update counts and tests with
the new inventory. Review generated changes and run a second sync to confirm
the result is stable. Applications need only the installed framework.
