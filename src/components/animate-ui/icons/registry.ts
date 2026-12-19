'use client';

/**
 * registry.ts
 *
 * Provides name-based access to Zero's Animate UI icon components for
 * config-driven UI. This file owns icon lookup metadata only; it does not
 * render icons or choose icon semantics for application features.
 */

import type { ComponentType } from 'react';
import type { IconProps } from './icon';
import { Accessibility } from './accessibility';
import { Activity } from './activity';
import { Airplay } from './airplay';
import { AlarmClock } from './alarm-clock';
import { AlignCenterHorizontal } from './align-center-horizontal';
import { AlignCenterVertical } from './align-center-vertical';
import { AlignEndHorizontal } from './align-end-horizontal';
import { AlignEndVertical } from './align-end-vertical';
import { AlignHorizontalDistributeCenter } from './align-horizontal-distribute-center';
import { AlignStartHorizontal } from './align-start-horizontal';
import { AlignStartVertical } from './align-start-vertical';
import { AlignVerticalDistributeCenter } from './align-vertical-distribute-center';
import { Archive } from './archive';
import { ArrowDown } from './arrow-down';
import { ArrowLeft } from './arrow-left';
import { ArrowRight } from './arrow-right';
import { ArrowUp } from './arrow-up';
import { ArrowUpDown } from './arrow-up-down';
import { AudioLines } from './audio-lines';
import { Axe } from './axe';
import { Axis3D } from './axis-3d';
import { BadgeCheck } from './badge-check';
import { BatteryCharging } from './battery-charging';
import { BatteryFull } from './battery-full';
import { BatteryLow } from './battery-low';
import { BatteryMedium } from './battery-medium';
import { Bell } from './bell';
import { BellOff } from './bell-off';
import { BellRing } from './bell-ring';
import { BetweenHorizontalEnd } from './between-horizontal-end';
import { BetweenHorizontalStart } from './between-horizontal-start';
import { BetweenVerticalEnd } from './between-vertical-end';
import { BetweenVerticalStart } from './between-vertical-start';
import { Binary } from './binary';
import { Blend } from './blend';
import { Blocks } from './blocks';
import { Bluetooth } from './bluetooth';
import { BookOpen } from './book-open';
import { BookText } from './book-text';
import { Bookmark } from './bookmark';
import { BookmarkCheck } from './bookmark-check';
import { BookmarkPlus } from './bookmark-plus';
import { Bot } from './bot';
import { BotMessageSquare } from './bot-message-square';
import { BotOff } from './bot-off';
import { Brush } from './brush';
import { BrushCleaning } from './brush-cleaning';
import { Calendar } from './calendar';
import { CalendarCheck } from './calendar-check';
import { CalendarClock } from './calendar-clock';
import { CalendarDays } from './calendar-days';
import { CalendarPlus } from './calendar-plus';
import { Camera } from './camera';
import { Cast } from './cast';
import { Cctv } from './cctv';
import { ChartBar } from './chart-bar';
import { ChartBarDecreasing } from './chart-bar-decreasing';
import { ChartBarIncreasing } from './chart-bar-increasing';
import { ChartColumn } from './chart-column';
import { ChartColumnDecreasing } from './chart-column-decreasing';
import { ChartColumnIncreasing } from './chart-column-increasing';
import { ChartLine } from './chart-line';
import { ChartNoAxesColumn } from './chart-no-axes-column';
import { ChartNoAxesColumnDecreasing } from './chart-no-axes-column-decreasing';
import { ChartNoAxesColumnIncreasing } from './chart-no-axes-column-increasing';
import { ChartScatter } from './chart-scatter';
import { ChartSpline } from './chart-spline';
import { Check } from './check';
import { CheckCheck } from './check-check';
import { CheckLine } from './check-line';
import { Cherry } from './cherry';
import { ChevronDown } from './chevron-down';
import { ChevronLeft } from './chevron-left';
import { ChevronLeftRight } from './chevron-left-right';
import { ChevronRight } from './chevron-right';
import { ChevronUp } from './chevron-up';
import { ChevronUpDown } from './chevron-up-down';
import { CircleAlert } from './circle-alert';
import { CircleCheck } from './circle-check';
import { CircleCheckBig } from './circle-check-big';
import { CirclePlus } from './circle-plus';
import { CircleQuestionMark } from './circle-question-mark';
import { CircleUserRound } from './circle-user-round';
import { CircleX } from './circle-x';
import { CircuitBoard } from './circuit-board';
import { Clapperboard } from './clapperboard';
import { Clipboard } from './clipboard';
import { ClipboardCheck } from './clipboard-check';
import { ClipboardList } from './clipboard-list';
import { Clock } from './clock';
import { Clock1 } from './clock-1';
import { Clock10 } from './clock-10';
import { Clock11 } from './clock-11';
import { Clock12 } from './clock-12';
import { Clock2 } from './clock-2';
import { Clock3 } from './clock-3';
import { Clock4 } from './clock-4';
import { Clock5 } from './clock-5';
import { Clock6 } from './clock-6';
import { Clock7 } from './clock-7';
import { Clock8 } from './clock-8';
import { Clock9 } from './clock-9';
import { ClockAlert } from './clock-alert';
import { ClockArrowDown } from './clock-arrow-down';
import { ClockArrowUp } from './clock-arrow-up';
import { ClockCheck } from './clock-check';
import { ClockFading } from './clock-fading';
import { ClockPlus } from './clock-plus';
import { CloudDownload } from './cloud-download';
import { CloudDrizzle } from './cloud-drizzle';
import { CloudHail } from './cloud-hail';
import { CloudLightning } from './cloud-lightning';
import { CloudMoon } from './cloud-moon';
import { CloudMoonRain } from './cloud-moon-rain';
import { CloudRain } from './cloud-rain';
import { CloudRainWind } from './cloud-rain-wind';
import { CloudSnow } from './cloud-snow';
import { CloudSun } from './cloud-sun';
import { CloudSunRain } from './cloud-sun-rain';
import { CloudUpload } from './cloud-upload';
import { Coffee } from './coffee';
import { Cog } from './cog';
import { Compass } from './compass';
import { Contrast } from './contrast';
import { Copy } from './copy';
import { CreditCard } from './credit-card';
import { Crop } from './crop';
import { Cross } from './cross';
import { Crown } from './crown';
import { Disc3 } from './disc-3';
import { Download } from './download';
import { Droplet } from './droplet';
import { Ellipsis } from './ellipsis';
import { EllipsisVertical } from './ellipsis-vertical';
import { EqualNot } from './equal-not';
import { EvCharger } from './ev-charger';
import { Expand } from './expand';
import { ExternalLink } from './external-link';
import { Eye } from './eye';
import { EyeClosed } from './eye-closed';
import { EyeOff } from './eye-off';
import { Fan } from './fan';
import { FastForward } from './fast-forward';
import { File } from './file';
import { FileCheck } from './file-check';
import { FileClock } from './file-clock';
import { FilePlus } from './file-plus';
import { FileText } from './file-text';
import { FileX } from './file-x';
import { Fingerprint } from './fingerprint';
import { Flag } from './flag';
import { Flame } from './flame';
import { Folder } from './folder';
import { FolderClock } from './folder-clock';
import { FolderOpen } from './folder-open';
import { Forklift } from './forklift';
import { Forward } from './forward';
import { Frame } from './frame';
import { GalleryHorizontal } from './gallery-horizontal';
import { GalleryHorizontalEnd } from './gallery-horizontal-end';
import { GalleryVertical } from './gallery-vertical';
import { GalleryVerticalEnd } from './gallery-vertical-end';
import { Gauge } from './gauge';
import { Gavel } from './gavel';
import { Ghost } from './ghost';
import { Gift } from './gift';
import { Globe } from './globe';
import { GraduationCap } from './graduation-cap';
import { Group } from './group';
import { Hammer } from './hammer';
import { Headphones } from './headphones';
import { Heart } from './heart';
import { Hourglass } from './hourglass';
import { House } from './house';
import { HouseWifi } from './house-wifi';
import { Image } from './image';
import { Infinity } from './infinity';
import { Info } from './info';
import { Kanban } from './kanban';
import { Key } from './key';
import { KeyRound } from './key-round';
import { Layers } from './layers';
import { Layers2 } from './layers-2';
import { LayoutDashboard } from './layout-dashboard';
import { LayoutTemplate } from './layout-template';
import { Leaf } from './leaf';
import { LibraryBig } from './library-big';
import { Lightbulb } from './lightbulb';
import { LightbulbOff } from './lightbulb-off';
import { Link } from './link';
import { Link2 } from './link-2';
import { List } from './list';
import { ListFilter } from './list-filter';
import { Loader } from './loader';
import { LoaderCircle } from './loader-circle';
import { LoaderPinwheel } from './loader-pinwheel';
import { Lock } from './lock';
import { LockKeyhole } from './lock-keyhole';
import { LockKeyholeOpen } from './lock-keyhole-open';
import { LockOpen } from './lock-open';
import { LogIn } from './log-in';
import { LogOut } from './log-out';
import { Mail } from './mail';
import { MailCheck } from './mail-check';
import { MailOpen } from './mail-open';
import { MapPin } from './map-pin';
import { MapPinOff } from './map-pin-off';
import { Maximize } from './maximize';
import { Megaphone } from './megaphone';
import { Menu } from './menu';
import { MessageCircle } from './message-circle';
import { MessageCircleCode } from './message-circle-code';
import { MessageCircleDashed } from './message-circle-dashed';
import { MessageCircleHeart } from './message-circle-heart';
import { MessageCircleMore } from './message-circle-more';
import { MessageCircleOff } from './message-circle-off';
import { MessageCirclePlus } from './message-circle-plus';
import { MessageCircleQuestion } from './message-circle-question';
import { MessageCircleWarning } from './message-circle-warning';
import { MessageCircleX } from './message-circle-x';
import { MessageSquare } from './message-square';
import { MessageSquareCode } from './message-square-code';
import { MessageSquareDashed } from './message-square-dashed';
import { MessageSquareDiff } from './message-square-diff';
import { MessageSquareDot } from './message-square-dot';
import { MessageSquareHeart } from './message-square-heart';
import { MessageSquareMore } from './message-square-more';
import { MessageSquareOff } from './message-square-off';
import { MessageSquarePlus } from './message-square-plus';
import { MessageSquareQuote } from './message-square-quote';
import { MessageSquareShare } from './message-square-share';
import { MessageSquareText } from './message-square-text';
import { MessageSquareWarning } from './message-square-warning';
import { MessageSquareX } from './message-square-x';
import { Mic } from './mic';
import { MicOff } from './mic-off';
import { Minimize } from './minimize';
import { Minus } from './minus';
import { Moon } from './moon';
import { MoonStar } from './moon-star';
import { MoveDown } from './move-down';
import { MoveLeft } from './move-left';
import { MoveRight } from './move-right';
import { MoveUp } from './move-up';
import { Music } from './music';
import { Nfc } from './nfc';
import { NotebookPen } from './notebook-pen';
import { OctagonAlert } from './octagon-alert';
import { Orbit } from './orbit';
import { Paintbrush } from './paintbrush';
import { Palette } from './palette';
import { PanelBottom } from './panel-bottom';
import { PanelBottomClose } from './panel-bottom-close';
import { PanelBottomOpen } from './panel-bottom-open';
import { PanelLeft } from './panel-left';
import { PanelLeftClose } from './panel-left-close';
import { PanelLeftOpen } from './panel-left-open';
import { PanelRight } from './panel-right';
import { PanelRightClose } from './panel-right-close';
import { PanelRightOpen } from './panel-right-open';
import { PanelTop } from './panel-top';
import { PanelTopClose } from './panel-top-close';
import { PanelTopOpen } from './panel-top-open';
import { Paperclip } from './paperclip';
import { PartyPopper } from './party-popper';
import { Pause } from './pause';
import { Pencil } from './pencil';
import { PencilLine } from './pencil-line';
import { PencilRuler } from './pencil-ruler';
import { Phone } from './phone';
import { PhoneCall } from './phone-call';
import { PhoneIncoming } from './phone-incoming';
import { PhoneOutgoing } from './phone-outgoing';
import { Pickaxe } from './pickaxe';
import { Pin } from './pin';
import { PinOff } from './pin-off';
import { Pipette } from './pipette';
import { PlaneTakeoff } from './plane-takeoff';
import { Play } from './play';
import { PlugZap } from './plug-zap';
import { Plus } from './plus';
import { Power } from './power';
import { Printer } from './printer';
import { Radio } from './radio';
import { RadioTower } from './radio-tower';
import { Redo } from './redo';
import { Redo2 } from './redo-2';
import { RefreshCcw } from './refresh-ccw';
import { RefreshCcwDot } from './refresh-ccw-dot';
import { RefreshCw } from './refresh-cw';
import { RefreshCwOff } from './refresh-cw-off';
import { Repeat } from './repeat';
import { Reply } from './reply';
import { Rewind } from './rewind';
import { Rocket } from './rocket';
import { RotateCcw } from './rotate-ccw';
import { RotateCcwKey } from './rotate-ccw-key';
import { RotateCw } from './rotate-cw';
import { Route } from './route';
import { Router } from './router';
import { Save } from './save';
import { Scissors } from './scissors';
import { ScissorsLineDashed } from './scissors-line-dashed';
import { Scroll } from './scroll';
import { Search } from './search';
import { Send } from './send';
import { SendHorizontal } from './send-horizontal';
import { Settings } from './settings';
import { Shapes } from './shapes';
import { Share } from './share';
import { Share2 } from './share-2';
import { ShieldCheck } from './shield-check';
import { ShoppingBag } from './shopping-bag';
import { ShoppingCart } from './shopping-cart';
import { Shrink } from './shrink';
import { Shuffle } from './shuffle';
import { Signal } from './signal';
import { SignalHigh } from './signal-high';
import { SignalLow } from './signal-low';
import { SignalMedium } from './signal-medium';
import { SignalZero } from './signal-zero';
import { SkipBack } from './skip-back';
import { SkipForward } from './skip-forward';
import { SlidersHorizontal } from './sliders-horizontal';
import { SlidersVertical } from './sliders-vertical';
import { Smartphone } from './smartphone';
import { Snowflake } from './snowflake';
import { Sparkle } from './sparkle';
import { Sparkles } from './sparkles';
import { SquareArrowOutDownLeft } from './square-arrow-out-down-left';
import { SquareArrowOutDownRight } from './square-arrow-out-down-right';
import { SquareArrowOutUpLeft } from './square-arrow-out-up-left';
import { SquareArrowOutUpRight } from './square-arrow-out-up-right';
import { SquareDashedKanban } from './square-dashed-kanban';
import { SquareKanban } from './square-kanban';
import { SquarePlus } from './square-plus';
import { SquareX } from './square-x';
import { Star } from './star';
import { Sun } from './sun';
import { SunDim } from './sun-dim';
import { SunMedium } from './sun-medium';
import { SunMoon } from './sun-moon';
import { Sunrise } from './sunrise';
import { Sunset } from './sunset';
import { Tag } from './tag';
import { Terminal } from './terminal';
import { Thermometer } from './thermometer';
import { ThumbsDown } from './thumbs-down';
import { ThumbsUp } from './thumbs-up';
import { Timer } from './timer';
import { TimerOff } from './timer-off';
import { ToggleLeft } from './toggle-left';
import { ToggleRight } from './toggle-right';
import { Trash } from './trash';
import { Trash2 } from './trash-2';
import { TrendingDown } from './trending-down';
import { TrendingUp } from './trending-up';
import { TriangleAlert } from './triangle-alert';
import { Trophy } from './trophy';
import { Type } from './type';
import { Umbrella } from './umbrella';
import { Undo } from './undo';
import { Undo2 } from './undo-2';
import { Ungroup } from './ungroup';
import { Unlink2 } from './unlink-2';
import { Unplug } from './unplug';
import { Upload } from './upload';
import { User } from './user';
import { UserCog } from './user-cog';
import { UserRound } from './user-round';
import { UserRoundCog } from './user-round-cog';
import { Users } from './users';
import { UsersRound } from './users-round';
import { Volume1 } from './volume-1';
import { Volume2 } from './volume-2';
import { VolumeOff } from './volume-off';
import { VolumeX } from './volume-x';
import { Wallet } from './wallet';
import { WandSparkles } from './wand-sparkles';
import { Waves } from './waves';
import { Wifi } from './wifi';
import { WifiCog } from './wifi-cog';
import { WifiHigh } from './wifi-high';
import { WifiLow } from './wifi-low';
import { WifiOff } from './wifi-off';
import { WifiPen } from './wifi-pen';
import { WifiSync } from './wifi-sync';
import { WifiZero } from './wifi-zero';
import { X } from './x';
import { Zap } from './zap';
import { ZoomIn } from './zoom-in';
import { ZoomOut } from './zoom-out';
import { HugeAccessibility } from './hugeicons-accessibility';
import { HugeActivity01 } from './hugeicons-activity-01';
import { HugeAdd01 } from './hugeicons-add-01';
import { HugeAirplay } from './hugeicons-airplay';
import { HugeAlarmClock } from './hugeicons-alarm-clock';
import { HugeArrowDown01 } from './hugeicons-arrow-down-01';
import { HugeArrowDown02 } from './hugeicons-arrow-down-02';
import { HugeArrowLeft01 } from './hugeicons-arrow-left-01';
import { HugeArrowLeft02 } from './hugeicons-arrow-left-02';
import { HugeArrowRight01 } from './hugeicons-arrow-right-01';
import { HugeArrowRight02 } from './hugeicons-arrow-right-02';
import { HugeArrowUp01 } from './hugeicons-arrow-up-01';
import { HugeArrowUp02 } from './hugeicons-arrow-up-02';
import { HugeArrowUpDown } from './hugeicons-arrow-up-down';
import { HugeAttachment01 } from './hugeicons-attachment-01';
import { HugeAudioLines } from './hugeicons-audio-lines';
import { HugeAxe } from './hugeicons-axe';
import { HugeBadgeCheck } from './hugeicons-badge-check';
import { HugeBatteryCharging } from './hugeicons-battery-charging';
import { HugeBatteryFull } from './hugeicons-battery-full';
import { HugeBatteryLow } from './hugeicons-battery-low';
import { HugeBatteryMedium01 } from './hugeicons-battery-medium-01';
import { HugeBellOff } from './hugeicons-bell-off';
import { HugeBellRing } from './hugeicons-bell-ring';
import { HugeBetweenHorizontalEnd } from './hugeicons-between-horizontal-end';
import { HugeBetweenHorizontalStart } from './hugeicons-between-horizontal-start';
import { HugeBetweenVerticalEnd } from './hugeicons-between-vertical-end';
import { HugeBetweenVerticalStart } from './hugeicons-between-vertical-start';
import { HugeBinary } from './hugeicons-binary';
import { HugeBlend } from './hugeicons-blend';
import { HugeBlocks } from './hugeicons-blocks';
import { HugeBluetooth } from './hugeicons-bluetooth';
import { HugeBookmark } from './hugeicons-bookmark';
import { HugeBookmarkCheck } from './hugeicons-bookmark-check';
import { HugeBookmarkPlus } from './hugeicons-bookmark-plus';
import { HugeBot } from './hugeicons-bot';
import { HugeBotMessageSquare } from './hugeicons-bot-message-square';
import { HugeBotOff } from './hugeicons-bot-off';
import { HugeBrush } from './hugeicons-brush';
import { HugeBrushCleaning } from './hugeicons-brush-cleaning';
import { HugeCalendar } from './hugeicons-calendar';
import { HugeCalendarCheck } from './hugeicons-calendar-check';
import { HugeCalendarClock } from './hugeicons-calendar-clock';
import { HugeCalendarPlus } from './hugeicons-calendar-plus';
import { HugeCamera } from './hugeicons-camera';
import { HugeCancel01 } from './hugeicons-cancel-01';
import { HugeCast } from './hugeicons-cast';
import { HugeCctv } from './hugeicons-cctv';
import { HugeChartBarDecreasing } from './hugeicons-chart-bar-decreasing';
import { HugeChartBarIncreasing } from './hugeicons-chart-bar-increasing';
import { HugeChartColumn } from './hugeicons-chart-column';
import { HugeChartColumnDecreasing } from './hugeicons-chart-column-decreasing';
import { HugeChartColumnIncreasing } from './hugeicons-chart-column-increasing';
import { HugeChartLine } from './hugeicons-chart-line';
import { HugeChartNoAxesColumn } from './hugeicons-chart-no-axes-column';
import { HugeChartNoAxesColumnDecreasing } from './hugeicons-chart-no-axes-column-decreasing';
import { HugeChartNoAxesColumnIncreasing } from './hugeicons-chart-no-axes-column-increasing';
import { HugeChartScatter } from './hugeicons-chart-scatter';
import { HugeChartSpline } from './hugeicons-chart-spline';
import { HugeCheck } from './hugeicons-check';
import { HugeCheckCheck } from './hugeicons-check-check';
import { HugeCheckLine } from './hugeicons-check-line';
import { HugeCheckmarkCircle02 } from './hugeicons-checkmark-circle-02';
import { HugeCherry } from './hugeicons-cherry';
import { HugeCircleCheckBig } from './hugeicons-circle-check-big';
import { HugeCirclePlus } from './hugeicons-circle-plus';
import { HugeCircleQuestionMark } from './hugeicons-circle-question-mark';
import { HugeCircleX } from './hugeicons-circle-x';
import { HugeCircuitBoard } from './hugeicons-circuit-board';
import { HugeClapperboard } from './hugeicons-clapperboard';
import { HugeClipboard } from './hugeicons-clipboard';
import { HugeClipboardCheck } from './hugeicons-clipboard-check';
import { HugeClipboardList } from './hugeicons-clipboard-list';
import { HugeClock01 } from './hugeicons-clock-01';
import { HugeClock02 } from './hugeicons-clock-02';
import { HugeClock03 } from './hugeicons-clock-03';
import { HugeClock04 } from './hugeicons-clock-04';
import { HugeClock05 } from './hugeicons-clock-05';
import { HugeClockAdd } from './hugeicons-clock-add';
import { HugeClockAlert } from './hugeicons-clock-alert';
import { HugeClockArrowDown } from './hugeicons-clock-arrow-down';
import { HugeClockArrowUp } from './hugeicons-clock-arrow-up';
import { HugeClockCheck } from './hugeicons-clock-check';
import { HugeClockFading } from './hugeicons-clock-fading';
import { HugeClockHour1 } from './hugeicons-clock-hour-1';
import { HugeClockHour10 } from './hugeicons-clock-hour-10';
import { HugeClockHour11 } from './hugeicons-clock-hour-11';
import { HugeClockHour12 } from './hugeicons-clock-hour-12';
import { HugeClockHour2 } from './hugeicons-clock-hour-2';
import { HugeClockHour3 } from './hugeicons-clock-hour-3';
import { HugeClockHour4 } from './hugeicons-clock-hour-4';
import { HugeClockHour5 } from './hugeicons-clock-hour-5';
import { HugeClockHour6 } from './hugeicons-clock-hour-6';
import { HugeClockHour7 } from './hugeicons-clock-hour-7';
import { HugeClockHour8 } from './hugeicons-clock-hour-8';
import { HugeClockHour9 } from './hugeicons-clock-hour-9';
import { HugeClockPlus } from './hugeicons-clock-plus';
import { HugeCloudDownload } from './hugeicons-cloud-download';
import { HugeCloudDrizzle } from './hugeicons-cloud-drizzle';
import { HugeCloudHail } from './hugeicons-cloud-hail';
import { HugeCloudLightning } from './hugeicons-cloud-lightning';
import { HugeCloudMoonRain } from './hugeicons-cloud-moon-rain';
import { HugeCloudRain } from './hugeicons-cloud-rain';
import { HugeCloudRainWind } from './hugeicons-cloud-rain-wind';
import { HugeCloudSnow } from './hugeicons-cloud-snow';
import { HugeCloudSunRain } from './hugeicons-cloud-sun-rain';
import { HugeCloudUpload } from './hugeicons-cloud-upload';
import { HugeCoffee02 } from './hugeicons-coffee-02';
import { HugeCog } from './hugeicons-cog';
import { HugeCompass } from './hugeicons-compass';
import { HugeComputerTerminal01 } from './hugeicons-computer-terminal-01';
import { HugeContrast } from './hugeicons-contrast';
import { HugeCopy01 } from './hugeicons-copy-01';
import { HugeCreditCard } from './hugeicons-credit-card';
import { HugeCrop } from './hugeicons-crop';
import { HugeCross } from './hugeicons-cross';
import { HugeCrown } from './hugeicons-crown';
import { HugeDelete02 } from './hugeicons-delete-02';
import { HugeDisc3 } from './hugeicons-disc-3';
import { HugeDownload01 } from './hugeicons-download-01';
import { HugeDownload04 } from './hugeicons-download-04';
import { HugeDroplet } from './hugeicons-droplet';
import { HugeEqualNot } from './hugeicons-equal-not';
import { HugeEvCharger } from './hugeicons-ev-charger';
import { HugeExpand } from './hugeicons-expand';
import { HugeEyeClosed } from './hugeicons-eye-closed';
import { HugeEyeOff } from './hugeicons-eye-off';
import { HugeFan } from './hugeicons-fan';
import { HugeFastForward } from './hugeicons-fast-forward';
import { HugeFavourite } from './hugeicons-favourite';
import { HugeFileCheck } from './hugeicons-file-check';
import { HugeFileClock } from './hugeicons-file-clock';
import { HugeFilePlus } from './hugeicons-file-plus';
import { HugeFileSliders } from './hugeicons-file-sliders';
import { HugeFileX } from './hugeicons-file-x';
import { HugeFilterHorizontal } from './hugeicons-filter-horizontal';
import { HugeFingerPrint } from './hugeicons-finger-print';
import { HugeFlag } from './hugeicons-flag';
import { HugeFlame } from './hugeicons-flame';
import { HugeFlash } from './hugeicons-flash';
import { HugeFolderClock } from './hugeicons-folder-clock';
import { HugeFolderOpen } from './hugeicons-folder-open';
import { HugeForklift } from './hugeicons-forklift';
import { HugeFrame } from './hugeicons-frame';
import { HugeGalleryHorizontal } from './hugeicons-gallery-horizontal';
import { HugeGalleryHorizontalEnd } from './hugeicons-gallery-horizontal-end';
import { HugeGalleryVertical } from './hugeicons-gallery-vertical';
import { HugeGalleryVerticalEnd } from './hugeicons-gallery-vertical-end';
import { HugeGauge } from './hugeicons-gauge';
import { HugeGavel } from './hugeicons-gavel';
import { HugeGhost } from './hugeicons-ghost';
import { HugeGift } from './hugeicons-gift';
import { HugeGlobe02 } from './hugeicons-globe-02';
import { HugeHammer } from './hugeicons-hammer';
import { HugeHeadphones } from './hugeicons-headphones';
import { HugeHome03 } from './hugeicons-home-03';
import { HugeHourglass } from './hugeicons-hourglass';
import { HugeHouseWifi } from './hugeicons-house-wifi';
import { HugeInfinity } from './hugeicons-infinity';
import { HugeInfo } from './hugeicons-info';
import { HugeKanban } from './hugeicons-kanban';
import { HugeKey01 } from './hugeicons-key-01';
import { HugeKeyRound } from './hugeicons-key-round';
import { HugeLayers01 } from './hugeicons-layers-01';
import { HugeLayoutDashboard } from './hugeicons-layout-dashboard';
import { HugeLeaf } from './hugeicons-leaf';
import { HugeLightbulb } from './hugeicons-lightbulb';
import { HugeLightbulbOff } from './hugeicons-lightbulb-off';
import { HugeLink01 } from './hugeicons-link-01';
import { HugeLinkSquare02 } from './hugeicons-link-square-02';
import { HugeList } from './hugeicons-list';
import { HugeLoading01 } from './hugeicons-loading-01';
import { HugeLoading02 } from './hugeicons-loading-02';
import { HugeLoading03 } from './hugeicons-loading-03';
import { HugeLocation01 } from './hugeicons-location-01';
import { HugeLockKeyhole } from './hugeicons-lock-keyhole';
import { HugeLockKeyholeOpen } from './hugeicons-lock-keyhole-open';
import { HugeLogin01 } from './hugeicons-login-01';
import { HugeLogout01 } from './hugeicons-logout-01';
import { HugeMail01 } from './hugeicons-mail-01';
import { HugeMailCheck } from './hugeicons-mail-check';
import { HugeMailOpen } from './hugeicons-mail-open';
import { HugeMapPinOff } from './hugeicons-map-pin-off';
import { HugeMaximize01 } from './hugeicons-maximize-01';
import { HugeMegaphone } from './hugeicons-megaphone';
import { HugeMenu01 } from './hugeicons-menu-01';
import { HugeMessage01 } from './hugeicons-message-01';
import { HugeMessageCircle } from './hugeicons-message-circle';
import { HugeMessageCircleCode } from './hugeicons-message-circle-code';
import { HugeMessageCircleDashed } from './hugeicons-message-circle-dashed';
import { HugeMessageCircleHeart } from './hugeicons-message-circle-heart';
import { HugeMessageCircleMore } from './hugeicons-message-circle-more';
import { HugeMessageCircleOff } from './hugeicons-message-circle-off';
import { HugeMessageCirclePlus } from './hugeicons-message-circle-plus';
import { HugeMessageCircleWarning } from './hugeicons-message-circle-warning';
import { HugeMessageCircleX } from './hugeicons-message-circle-x';
import { HugeMessageSquareCode } from './hugeicons-message-square-code';
import { HugeMessageSquareDashed } from './hugeicons-message-square-dashed';
import { HugeMessageSquareDiff } from './hugeicons-message-square-diff';
import { HugeMessageSquareDot } from './hugeicons-message-square-dot';
import { HugeMessageSquareHeart } from './hugeicons-message-square-heart';
import { HugeMessageSquareMore } from './hugeicons-message-square-more';
import { HugeMessageSquareOff } from './hugeicons-message-square-off';
import { HugeMessageSquarePlus } from './hugeicons-message-square-plus';
import { HugeMessageSquareQuote } from './hugeicons-message-square-quote';
import { HugeMessageSquareShare } from './hugeicons-message-square-share';
import { HugeMessageSquareText } from './hugeicons-message-square-text';
import { HugeMessageSquareWarning } from './hugeicons-message-square-warning';
import { HugeMessageSquareX } from './hugeicons-message-square-x';
import { HugeMic } from './hugeicons-mic';
import { HugeMicOff } from './hugeicons-mic-off';
import { HugeMinimize01 } from './hugeicons-minimize-01';
import { HugeMinusSign } from './hugeicons-minus-sign';
import { HugeMoon02 } from './hugeicons-moon-02';
import { HugeMoonStar } from './hugeicons-moon-star';
import { HugeMoreHorizontal } from './hugeicons-more-horizontal';
import { HugeMoreVertical } from './hugeicons-more-vertical';
import { HugeMoveDown } from './hugeicons-move-down';
import { HugeMoveLeft } from './hugeicons-move-left';
import { HugeMoveRight } from './hugeicons-move-right';
import { HugeMoveUp } from './hugeicons-move-up';
import { HugeMusic3 } from './hugeicons-music-3';
import { HugeNfc } from './hugeicons-nfc';
import { HugeNotification01 } from './hugeicons-notification-01';
import { HugeOctagonAlert } from './hugeicons-octagon-alert';
import { HugeOrbit } from './hugeicons-orbit';
import { HugePaintbrush } from './hugeicons-paintbrush';
import { HugePanelBottom } from './hugeicons-panel-bottom';
import { HugePanelBottomClose } from './hugeicons-panel-bottom-close';
import { HugePanelBottomOpen } from './hugeicons-panel-bottom-open';
import { HugePanelLeft } from './hugeicons-panel-left';
import { HugePanelLeftClose } from './hugeicons-panel-left-close';
import { HugePanelLeftOpen } from './hugeicons-panel-left-open';
import { HugePanelRight } from './hugeicons-panel-right';
import { HugePanelRightClose } from './hugeicons-panel-right-close';
import { HugePanelRightOpen } from './hugeicons-panel-right-open';
import { HugePanelTop } from './hugeicons-panel-top';
import { HugePanelTopClose } from './hugeicons-panel-top-close';
import { HugePanelTopOpen } from './hugeicons-panel-top-open';
import { HugePartyPopper } from './hugeicons-party-popper';
import { HugePause } from './hugeicons-pause';
import { HugePencilEdit02 } from './hugeicons-pencil-edit-02';
import { HugePhone } from './hugeicons-phone';
import { HugePhoneCall } from './hugeicons-phone-call';
import { HugePhoneIncoming } from './hugeicons-phone-incoming';
import { HugePhoneOutgoing } from './hugeicons-phone-outgoing';
import { HugePickaxe } from './hugeicons-pickaxe';
import { HugePin } from './hugeicons-pin';
import { HugePinOff } from './hugeicons-pin-off';
import { HugePlaneTakeoff } from './hugeicons-plane-takeoff';
import { HugePlay } from './hugeicons-play';
import { HugePlugZap } from './hugeicons-plug-zap';
import { HugePlusSign } from './hugeicons-plus-sign';
import { HugePower } from './hugeicons-power';
import { HugePreferenceHorizontal } from './hugeicons-preference-horizontal';
import { HugePreferenceVertical } from './hugeicons-preference-vertical';
import { HugePrinter } from './hugeicons-printer';
import { HugeRadio } from './hugeicons-radio';
import { HugeRadioTower } from './hugeicons-radio-tower';
import { HugeRedo02 } from './hugeicons-redo-02';
import { HugeRefresh } from './hugeicons-refresh';
import { HugeRefreshCcw } from './hugeicons-refresh-ccw';
import { HugeRefreshCcwDot } from './hugeicons-refresh-ccw-dot';
import { HugeRefreshCwOff } from './hugeicons-refresh-cw-off';
import { HugeRepeat } from './hugeicons-repeat';
import { HugeReply } from './hugeicons-reply';
import { HugeRewind } from './hugeicons-rewind';
import { HugeRocket01 } from './hugeicons-rocket-01';
import { HugeRotateCcw } from './hugeicons-rotate-ccw';
import { HugeRotateCcwKey } from './hugeicons-rotate-ccw-key';
import { HugeRotateClockwise } from './hugeicons-rotate-clockwise';
import { HugeRotateLeft01 } from './hugeicons-rotate-left-01';
import { HugeRotateRight01 } from './hugeicons-rotate-right-01';
import { HugeRoute } from './hugeicons-route';
import { HugeRouter } from './hugeicons-router';
import { HugeSave } from './hugeicons-save';
import { HugeScissors } from './hugeicons-scissors';
import { HugeScissorsLineDashed } from './hugeicons-scissors-line-dashed';
import { HugeSearch01 } from './hugeicons-search-01';
import { HugeSendHorizontal } from './hugeicons-send-horizontal';
import { HugeSent } from './hugeicons-sent';
import { HugeSettings02 } from './hugeicons-settings-02';
import { HugeSettings04 } from './hugeicons-settings-04';
import { HugeSettings05 } from './hugeicons-settings-05';
import { HugeShare03 } from './hugeicons-share-03';
import { HugeShare08 } from './hugeicons-share-08';
import { HugeShieldCheck } from './hugeicons-shield-check';
import { HugeShoppingBag } from './hugeicons-shopping-bag';
import { HugeShoppingCart } from './hugeicons-shopping-cart';
import { HugeShrink } from './hugeicons-shrink';
import { HugeShuffle } from './hugeicons-shuffle';
import { HugeSignalFull01 } from './hugeicons-signal-full-01';
import { HugeSignalHigh } from './hugeicons-signal-high';
import { HugeSignalLow } from './hugeicons-signal-low';
import { HugeSignalMedium } from './hugeicons-signal-medium';
import { HugeSignalZero } from './hugeicons-signal-zero';
import { HugeSkipBack } from './hugeicons-skip-back';
import { HugeSkipForward } from './hugeicons-skip-forward';
import { HugeSlidersHorizontal } from './hugeicons-sliders-horizontal';
import { HugeSlidersVertical } from './hugeicons-sliders-vertical';
import { HugeSnowflake } from './hugeicons-snowflake';
import { HugeSparkle } from './hugeicons-sparkle';
import { HugeSparkles } from './hugeicons-sparkles';
import { HugeSquareArrowOutDownLeft } from './hugeicons-square-arrow-out-down-left';
import { HugeSquareArrowOutDownRight } from './hugeicons-square-arrow-out-down-right';
import { HugeSquareArrowOutUpLeft } from './hugeicons-square-arrow-out-up-left';
import { HugeSquareArrowOutUpRight } from './hugeicons-square-arrow-out-up-right';
import { HugeSquareDashedKanban } from './hugeicons-square-dashed-kanban';
import { HugeSquareKanban } from './hugeicons-square-kanban';
import { HugeSquareLock02 } from './hugeicons-square-lock-02';
import { HugeSquarePlus } from './hugeicons-square-plus';
import { HugeSquareUnlock02 } from './hugeicons-square-unlock-02';
import { HugeSquareX } from './hugeicons-square-x';
import { HugeStar } from './hugeicons-star';
import { HugeSun03 } from './hugeicons-sun-03';
import { HugeSunDim } from './hugeicons-sun-dim';
import { HugeSunMedium } from './hugeicons-sun-medium';
import { HugeSunMoon } from './hugeicons-sun-moon';
import { HugeSunrise } from './hugeicons-sunrise';
import { HugeSunset } from './hugeicons-sunset';
import { HugeTag } from './hugeicons-tag';
import { HugeTarget01 } from './hugeicons-target-01';
import { HugeTemperature } from './hugeicons-temperature';
import { HugeThumbsDown } from './hugeicons-thumbs-down';
import { HugeThumbsUp } from './hugeicons-thumbs-up';
import { HugeTimer } from './hugeicons-timer';
import { HugeTimerOff } from './hugeicons-timer-off';
import { HugeToggleLeft } from './hugeicons-toggle-left';
import { HugeToggleRight } from './hugeicons-toggle-right';
import { HugeTrash } from './hugeicons-trash';
import { HugeTrendingDown } from './hugeicons-trending-down';
import { HugeTrendingUp } from './hugeicons-trending-up';
import { HugeTriangleAlert } from './hugeicons-triangle-alert';
import { HugeTrophy } from './hugeicons-trophy';
import { HugeUmbrella } from './hugeicons-umbrella';
import { HugeUndo02 } from './hugeicons-undo-02';
import { HugeUnplug } from './hugeicons-unplug';
import { HugeUpload01 } from './hugeicons-upload-01';
import { HugeUpload04 } from './hugeicons-upload-04';
import { HugeUser } from './hugeicons-user';
import { HugeUserRound } from './hugeicons-user-round';
import { HugeUsers } from './hugeicons-users';
import { HugeUsersRound } from './hugeicons-users-round';
import { HugeView } from './hugeicons-view';
import { HugeVolume01 } from './hugeicons-volume-01';
import { HugeVolumeHigh } from './hugeicons-volume-high';
import { HugeVolumeMute01 } from './hugeicons-volume-mute-01';
import { HugeVolumeOff } from './hugeicons-volume-off';
import { HugeVolumeX } from './hugeicons-volume-x';
import { HugeWallet } from './hugeicons-wallet';
import { HugeWandSparkles } from './hugeicons-wand-sparkles';
import { HugeWaves } from './hugeicons-waves';
import { HugeWifi01 } from './hugeicons-wifi-01';
import { HugeWifi02 } from './hugeicons-wifi-02';
import { HugeWifiCircle } from './hugeicons-wifi-circle';
import { HugeWifiCog } from './hugeicons-wifi-cog';
import { HugeWifiConnected01 } from './hugeicons-wifi-connected-01';
import { HugeWifiConnected02 } from './hugeicons-wifi-connected-02';
import { HugeWifiConnected03 } from './hugeicons-wifi-connected-03';
import { HugeWifiDisconnected01 } from './hugeicons-wifi-disconnected-01';
import { HugeWifiDisconnected02 } from './hugeicons-wifi-disconnected-02';
import { HugeWifiDisconnected03 } from './hugeicons-wifi-disconnected-03';
import { HugeWifiDisconnected04 } from './hugeicons-wifi-disconnected-04';
import { HugeWifiError01 } from './hugeicons-wifi-error-01';
import { HugeWifiError02 } from './hugeicons-wifi-error-02';
import { HugeWifiFullSignal } from './hugeicons-wifi-full-signal';
import { HugeWifiHigh } from './hugeicons-wifi-high';
import { HugeWifiLocation } from './hugeicons-wifi-location';
import { HugeWifiLock } from './hugeicons-wifi-lock';
import { HugeWifiLow } from './hugeicons-wifi-low';
import { HugeWifiLowSignal } from './hugeicons-wifi-low-signal';
import { HugeWifiMediumSignal } from './hugeicons-wifi-medium-signal';
import { HugeWifiOff01 } from './hugeicons-wifi-off-01';
import { HugeWifiOff02 } from './hugeicons-wifi-off-02';
import { HugeWifiPen } from './hugeicons-wifi-pen';
import { HugeWifiSquare } from './hugeicons-wifi-square';
import { HugeWifiSync } from './hugeicons-wifi-sync';
import { HugeWifiUnlock } from './hugeicons-wifi-unlock';
import { HugeWifiZero } from './hugeicons-wifi-zero';
import { HugeZoomIn } from './hugeicons-zoom-in';
import { HugeZoomOut } from './hugeicons-zoom-out';

export type ZeroAnimatedIconComponent = ComponentType<IconProps<any>>;

export const zeroAnimatedIcons = {
  'accessibility': Accessibility,
  'activity': Activity,
  'airplay': Airplay,
  'alarm-clock': AlarmClock,
  'align-center-horizontal': AlignCenterHorizontal,
  'align-center-vertical': AlignCenterVertical,
  'align-end-horizontal': AlignEndHorizontal,
  'align-end-vertical': AlignEndVertical,
  'align-horizontal-distribute-center': AlignHorizontalDistributeCenter,
  'align-start-horizontal': AlignStartHorizontal,
  'align-start-vertical': AlignStartVertical,
  'align-vertical-distribute-center': AlignVerticalDistributeCenter,
  'archive': Archive,
  'arrow-down': ArrowDown,
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'arrow-up': ArrowUp,
  'arrow-up-down': ArrowUpDown,
  'audio-lines': AudioLines,
  'axe': Axe,
  'axis-3d': Axis3D,
  'badge-check': BadgeCheck,
  'battery-charging': BatteryCharging,
  'battery-full': BatteryFull,
  'battery-low': BatteryLow,
  'battery-medium': BatteryMedium,
  'bell': Bell,
  'bell-off': BellOff,
  'bell-ring': BellRing,
  'between-horizontal-end': BetweenHorizontalEnd,
  'between-horizontal-start': BetweenHorizontalStart,
  'between-vertical-end': BetweenVerticalEnd,
  'between-vertical-start': BetweenVerticalStart,
  'binary': Binary,
  'blend': Blend,
  'blocks': Blocks,
  'bluetooth': Bluetooth,
  'book-open': BookOpen,
  'book-text': BookText,
  'bookmark': Bookmark,
  'bookmark-check': BookmarkCheck,
  'bookmark-plus': BookmarkPlus,
  'bot': Bot,
  'bot-message-square': BotMessageSquare,
  'bot-off': BotOff,
  'brush': Brush,
  'brush-cleaning': BrushCleaning,
  'calendar': Calendar,
  'calendar-check': CalendarCheck,
  'calendar-clock': CalendarClock,
  'calendar-days': CalendarDays,
  'calendar-plus': CalendarPlus,
  'camera': Camera,
  'cast': Cast,
  'cctv': Cctv,
  'chart-bar': ChartBar,
  'chart-bar-decreasing': ChartBarDecreasing,
  'chart-bar-increasing': ChartBarIncreasing,
  'chart-column': ChartColumn,
  'chart-column-decreasing': ChartColumnDecreasing,
  'chart-column-increasing': ChartColumnIncreasing,
  'chart-line': ChartLine,
  'chart-no-axes-column': ChartNoAxesColumn,
  'chart-no-axes-column-decreasing': ChartNoAxesColumnDecreasing,
  'chart-no-axes-column-increasing': ChartNoAxesColumnIncreasing,
  'chart-scatter': ChartScatter,
  'chart-spline': ChartSpline,
  'check': Check,
  'check-check': CheckCheck,
  'check-line': CheckLine,
  'cherry': Cherry,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-left-right': ChevronLeftRight,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  'chevron-up-down': ChevronUpDown,
  'circle-alert': CircleAlert,
  'circle-check': CircleCheck,
  'circle-check-big': CircleCheckBig,
  'circle-plus': CirclePlus,
  'circle-question-mark': CircleQuestionMark,
  'circle-user-round': CircleUserRound,
  'circle-x': CircleX,
  'circuit-board': CircuitBoard,
  'clapperboard': Clapperboard,
  'clipboard': Clipboard,
  'clipboard-check': ClipboardCheck,
  'clipboard-list': ClipboardList,
  'clock': Clock,
  'clock-1': Clock1,
  'clock-10': Clock10,
  'clock-11': Clock11,
  'clock-12': Clock12,
  'clock-2': Clock2,
  'clock-3': Clock3,
  'clock-4': Clock4,
  'clock-5': Clock5,
  'clock-6': Clock6,
  'clock-7': Clock7,
  'clock-8': Clock8,
  'clock-9': Clock9,
  'clock-alert': ClockAlert,
  'clock-arrow-down': ClockArrowDown,
  'clock-arrow-up': ClockArrowUp,
  'clock-check': ClockCheck,
  'clock-fading': ClockFading,
  'clock-plus': ClockPlus,
  'cloud-download': CloudDownload,
  'cloud-drizzle': CloudDrizzle,
  'cloud-hail': CloudHail,
  'cloud-lightning': CloudLightning,
  'cloud-moon': CloudMoon,
  'cloud-moon-rain': CloudMoonRain,
  'cloud-rain': CloudRain,
  'cloud-rain-wind': CloudRainWind,
  'cloud-snow': CloudSnow,
  'cloud-sun': CloudSun,
  'cloud-sun-rain': CloudSunRain,
  'cloud-upload': CloudUpload,
  'coffee': Coffee,
  'cog': Cog,
  'compass': Compass,
  'contrast': Contrast,
  'copy': Copy,
  'credit-card': CreditCard,
  'crop': Crop,
  'cross': Cross,
  'crown': Crown,
  'disc-3': Disc3,
  'download': Download,
  'droplet': Droplet,
  'ellipsis': Ellipsis,
  'ellipsis-vertical': EllipsisVertical,
  'equal-not': EqualNot,
  'ev-charger': EvCharger,
  'expand': Expand,
  'external-link': ExternalLink,
  'eye': Eye,
  'eye-closed': EyeClosed,
  'eye-off': EyeOff,
  'fan': Fan,
  'fast-forward': FastForward,
  'file': File,
  'file-check': FileCheck,
  'file-clock': FileClock,
  'file-plus': FilePlus,
  'file-text': FileText,
  'file-x': FileX,
  'fingerprint': Fingerprint,
  'flag': Flag,
  'flame': Flame,
  'folder': Folder,
  'folder-clock': FolderClock,
  'folder-open': FolderOpen,
  'forklift': Forklift,
  'forward': Forward,
  'frame': Frame,
  'gallery-horizontal': GalleryHorizontal,
  'gallery-horizontal-end': GalleryHorizontalEnd,
  'gallery-vertical': GalleryVertical,
  'gallery-vertical-end': GalleryVerticalEnd,
  'gauge': Gauge,
  'gavel': Gavel,
  'ghost': Ghost,
  'gift': Gift,
  'globe': Globe,
  'graduation-cap': GraduationCap,
  'group': Group,
  'hammer': Hammer,
  'headphones': Headphones,
  'heart': Heart,
  'hourglass': Hourglass,
  'house': House,
  'house-wifi': HouseWifi,
  'image': Image,
  'infinity': Infinity,
  'info': Info,
  'kanban': Kanban,
  'key': Key,
  'key-round': KeyRound,
  'layers': Layers,
  'layers-2': Layers2,
  'layout-dashboard': LayoutDashboard,
  'layout-template': LayoutTemplate,
  'leaf': Leaf,
  'library-big': LibraryBig,
  'lightbulb': Lightbulb,
  'lightbulb-off': LightbulbOff,
  'link': Link,
  'link-2': Link2,
  'list': List,
  'list-filter': ListFilter,
  'loader': Loader,
  'loader-circle': LoaderCircle,
  'loader-pinwheel': LoaderPinwheel,
  'lock': Lock,
  'lock-keyhole': LockKeyhole,
  'lock-keyhole-open': LockKeyholeOpen,
  'lock-open': LockOpen,
  'log-in': LogIn,
  'log-out': LogOut,
  'mail': Mail,
  'mail-check': MailCheck,
  'mail-open': MailOpen,
  'map-pin': MapPin,
  'map-pin-off': MapPinOff,
  'maximize': Maximize,
  'megaphone': Megaphone,
  'menu': Menu,
  'message-circle': MessageCircle,
  'message-circle-code': MessageCircleCode,
  'message-circle-dashed': MessageCircleDashed,
  'message-circle-heart': MessageCircleHeart,
  'message-circle-more': MessageCircleMore,
  'message-circle-off': MessageCircleOff,
  'message-circle-plus': MessageCirclePlus,
  'message-circle-question': MessageCircleQuestion,
  'message-circle-warning': MessageCircleWarning,
  'message-circle-x': MessageCircleX,
  'message-square': MessageSquare,
  'message-square-code': MessageSquareCode,
  'message-square-dashed': MessageSquareDashed,
  'message-square-diff': MessageSquareDiff,
  'message-square-dot': MessageSquareDot,
  'message-square-heart': MessageSquareHeart,
  'message-square-more': MessageSquareMore,
  'message-square-off': MessageSquareOff,
  'message-square-plus': MessageSquarePlus,
  'message-square-quote': MessageSquareQuote,
  'message-square-share': MessageSquareShare,
  'message-square-text': MessageSquareText,
  'message-square-warning': MessageSquareWarning,
  'message-square-x': MessageSquareX,
  'mic': Mic,
  'mic-off': MicOff,
  'minimize': Minimize,
  'minus': Minus,
  'moon': Moon,
  'moon-star': MoonStar,
  'move-down': MoveDown,
  'move-left': MoveLeft,
  'move-right': MoveRight,
  'move-up': MoveUp,
  'music': Music,
  'nfc': Nfc,
  'notebook-pen': NotebookPen,
  'octagon-alert': OctagonAlert,
  'orbit': Orbit,
  'paintbrush': Paintbrush,
  'palette': Palette,
  'panel-bottom': PanelBottom,
  'panel-bottom-close': PanelBottomClose,
  'panel-bottom-open': PanelBottomOpen,
  'panel-left': PanelLeft,
  'panel-left-close': PanelLeftClose,
  'panel-left-open': PanelLeftOpen,
  'panel-right': PanelRight,
  'panel-right-close': PanelRightClose,
  'panel-right-open': PanelRightOpen,
  'panel-top': PanelTop,
  'panel-top-close': PanelTopClose,
  'panel-top-open': PanelTopOpen,
  'paperclip': Paperclip,
  'party-popper': PartyPopper,
  'pause': Pause,
  'pencil': Pencil,
  'pencil-line': PencilLine,
  'pencil-ruler': PencilRuler,
  'phone': Phone,
  'phone-call': PhoneCall,
  'phone-incoming': PhoneIncoming,
  'phone-outgoing': PhoneOutgoing,
  'pickaxe': Pickaxe,
  'pin': Pin,
  'pin-off': PinOff,
  'pipette': Pipette,
  'plane-takeoff': PlaneTakeoff,
  'play': Play,
  'plug-zap': PlugZap,
  'plus': Plus,
  'power': Power,
  'printer': Printer,
  'radio': Radio,
  'radio-tower': RadioTower,
  'redo': Redo,
  'redo-2': Redo2,
  'refresh-ccw': RefreshCcw,
  'refresh-ccw-dot': RefreshCcwDot,
  'refresh-cw': RefreshCw,
  'refresh-cw-off': RefreshCwOff,
  'repeat': Repeat,
  'reply': Reply,
  'rewind': Rewind,
  'rocket': Rocket,
  'rotate-ccw': RotateCcw,
  'rotate-ccw-key': RotateCcwKey,
  'rotate-cw': RotateCw,
  'route': Route,
  'router': Router,
  'save': Save,
  'scissors': Scissors,
  'scissors-line-dashed': ScissorsLineDashed,
  'scroll': Scroll,
  'search': Search,
  'send': Send,
  'send-horizontal': SendHorizontal,
  'settings': Settings,
  'shapes': Shapes,
  'share': Share,
  'share-2': Share2,
  'shield-check': ShieldCheck,
  'shopping-bag': ShoppingBag,
  'shopping-cart': ShoppingCart,
  'shrink': Shrink,
  'shuffle': Shuffle,
  'signal': Signal,
  'signal-high': SignalHigh,
  'signal-low': SignalLow,
  'signal-medium': SignalMedium,
  'signal-zero': SignalZero,
  'skip-back': SkipBack,
  'skip-forward': SkipForward,
  'sliders-horizontal': SlidersHorizontal,
  'sliders-vertical': SlidersVertical,
  'smartphone': Smartphone,
  'snowflake': Snowflake,
  'sparkle': Sparkle,
  'sparkles': Sparkles,
  'square-arrow-out-down-left': SquareArrowOutDownLeft,
  'square-arrow-out-down-right': SquareArrowOutDownRight,
  'square-arrow-out-up-left': SquareArrowOutUpLeft,
  'square-arrow-out-up-right': SquareArrowOutUpRight,
  'square-dashed-kanban': SquareDashedKanban,
  'square-kanban': SquareKanban,
  'square-plus': SquarePlus,
  'square-x': SquareX,
  'star': Star,
  'sun': Sun,
  'sun-dim': SunDim,
  'sun-medium': SunMedium,
  'sun-moon': SunMoon,
  'sunrise': Sunrise,
  'sunset': Sunset,
  'tag': Tag,
  'terminal': Terminal,
  'thermometer': Thermometer,
  'thumbs-down': ThumbsDown,
  'thumbs-up': ThumbsUp,
  'timer': Timer,
  'timer-off': TimerOff,
  'toggle-left': ToggleLeft,
  'toggle-right': ToggleRight,
  'trash': Trash,
  'trash-2': Trash2,
  'trending-down': TrendingDown,
  'trending-up': TrendingUp,
  'triangle-alert': TriangleAlert,
  'trophy': Trophy,
  'type': Type,
  'umbrella': Umbrella,
  'undo': Undo,
  'undo-2': Undo2,
  'ungroup': Ungroup,
  'unlink-2': Unlink2,
  'unplug': Unplug,
  'upload': Upload,
  'user': User,
  'user-cog': UserCog,
  'user-round': UserRound,
  'user-round-cog': UserRoundCog,
  'users': Users,
  'users-round': UsersRound,
  'volume-1': Volume1,
  'volume-2': Volume2,
  'volume-off': VolumeOff,
  'volume-x': VolumeX,
  'wallet': Wallet,
  'wand-sparkles': WandSparkles,
  'waves': Waves,
  'wifi': Wifi,
  'wifi-cog': WifiCog,
  'wifi-high': WifiHigh,
  'wifi-low': WifiLow,
  'wifi-off': WifiOff,
  'wifi-pen': WifiPen,
  'wifi-sync': WifiSync,
  'wifi-zero': WifiZero,
  'x': X,
  'zap': Zap,
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
  'hugeicons-accessibility': HugeAccessibility,
  'hugeicons-activity-01': HugeActivity01,
  'hugeicons-add-01': HugeAdd01,
  'hugeicons-airplay': HugeAirplay,
  'hugeicons-alarm-clock': HugeAlarmClock,
  'hugeicons-arrow-down-01': HugeArrowDown01,
  'hugeicons-arrow-down-02': HugeArrowDown02,
  'hugeicons-arrow-left-01': HugeArrowLeft01,
  'hugeicons-arrow-left-02': HugeArrowLeft02,
  'hugeicons-arrow-right-01': HugeArrowRight01,
  'hugeicons-arrow-right-02': HugeArrowRight02,
  'hugeicons-arrow-up-01': HugeArrowUp01,
  'hugeicons-arrow-up-02': HugeArrowUp02,
  'hugeicons-arrow-up-down': HugeArrowUpDown,
  'hugeicons-attachment-01': HugeAttachment01,
  'hugeicons-audio-lines': HugeAudioLines,
  'hugeicons-axe': HugeAxe,
  'hugeicons-badge-check': HugeBadgeCheck,
  'hugeicons-battery-charging': HugeBatteryCharging,
  'hugeicons-battery-full': HugeBatteryFull,
  'hugeicons-battery-low': HugeBatteryLow,
  'hugeicons-battery-medium-01': HugeBatteryMedium01,
  'hugeicons-bell-off': HugeBellOff,
  'hugeicons-bell-ring': HugeBellRing,
  'hugeicons-between-horizontal-end': HugeBetweenHorizontalEnd,
  'hugeicons-between-horizontal-start': HugeBetweenHorizontalStart,
  'hugeicons-between-vertical-end': HugeBetweenVerticalEnd,
  'hugeicons-between-vertical-start': HugeBetweenVerticalStart,
  'hugeicons-binary': HugeBinary,
  'hugeicons-blend': HugeBlend,
  'hugeicons-blocks': HugeBlocks,
  'hugeicons-bluetooth': HugeBluetooth,
  'hugeicons-bookmark': HugeBookmark,
  'hugeicons-bookmark-check': HugeBookmarkCheck,
  'hugeicons-bookmark-plus': HugeBookmarkPlus,
  'hugeicons-bot': HugeBot,
  'hugeicons-bot-message-square': HugeBotMessageSquare,
  'hugeicons-bot-off': HugeBotOff,
  'hugeicons-brush': HugeBrush,
  'hugeicons-brush-cleaning': HugeBrushCleaning,
  'hugeicons-calendar': HugeCalendar,
  'hugeicons-calendar-check': HugeCalendarCheck,
  'hugeicons-calendar-clock': HugeCalendarClock,
  'hugeicons-calendar-plus': HugeCalendarPlus,
  'hugeicons-camera': HugeCamera,
  'hugeicons-cancel-01': HugeCancel01,
  'hugeicons-cast': HugeCast,
  'hugeicons-cctv': HugeCctv,
  'hugeicons-chart-bar-decreasing': HugeChartBarDecreasing,
  'hugeicons-chart-bar-increasing': HugeChartBarIncreasing,
  'hugeicons-chart-column': HugeChartColumn,
  'hugeicons-chart-column-decreasing': HugeChartColumnDecreasing,
  'hugeicons-chart-column-increasing': HugeChartColumnIncreasing,
  'hugeicons-chart-line': HugeChartLine,
  'hugeicons-chart-no-axes-column': HugeChartNoAxesColumn,
  'hugeicons-chart-no-axes-column-decreasing': HugeChartNoAxesColumnDecreasing,
  'hugeicons-chart-no-axes-column-increasing': HugeChartNoAxesColumnIncreasing,
  'hugeicons-chart-scatter': HugeChartScatter,
  'hugeicons-chart-spline': HugeChartSpline,
  'hugeicons-check': HugeCheck,
  'hugeicons-check-check': HugeCheckCheck,
  'hugeicons-check-line': HugeCheckLine,
  'hugeicons-checkmark-circle-02': HugeCheckmarkCircle02,
  'hugeicons-cherry': HugeCherry,
  'hugeicons-circle-check-big': HugeCircleCheckBig,
  'hugeicons-circle-plus': HugeCirclePlus,
  'hugeicons-circle-question-mark': HugeCircleQuestionMark,
  'hugeicons-circle-x': HugeCircleX,
  'hugeicons-circuit-board': HugeCircuitBoard,
  'hugeicons-clapperboard': HugeClapperboard,
  'hugeicons-clipboard': HugeClipboard,
  'hugeicons-clipboard-check': HugeClipboardCheck,
  'hugeicons-clipboard-list': HugeClipboardList,
  'hugeicons-clock-01': HugeClock01,
  'hugeicons-clock-02': HugeClock02,
  'hugeicons-clock-03': HugeClock03,
  'hugeicons-clock-04': HugeClock04,
  'hugeicons-clock-05': HugeClock05,
  'hugeicons-clock-add': HugeClockAdd,
  'hugeicons-clock-alert': HugeClockAlert,
  'hugeicons-clock-arrow-down': HugeClockArrowDown,
  'hugeicons-clock-arrow-up': HugeClockArrowUp,
  'hugeicons-clock-check': HugeClockCheck,
  'hugeicons-clock-fading': HugeClockFading,
  'hugeicons-clock-hour-1': HugeClockHour1,
  'hugeicons-clock-hour-10': HugeClockHour10,
  'hugeicons-clock-hour-11': HugeClockHour11,
  'hugeicons-clock-hour-12': HugeClockHour12,
  'hugeicons-clock-hour-2': HugeClockHour2,
  'hugeicons-clock-hour-3': HugeClockHour3,
  'hugeicons-clock-hour-4': HugeClockHour4,
  'hugeicons-clock-hour-5': HugeClockHour5,
  'hugeicons-clock-hour-6': HugeClockHour6,
  'hugeicons-clock-hour-7': HugeClockHour7,
  'hugeicons-clock-hour-8': HugeClockHour8,
  'hugeicons-clock-hour-9': HugeClockHour9,
  'hugeicons-clock-plus': HugeClockPlus,
  'hugeicons-cloud-download': HugeCloudDownload,
  'hugeicons-cloud-drizzle': HugeCloudDrizzle,
  'hugeicons-cloud-hail': HugeCloudHail,
  'hugeicons-cloud-lightning': HugeCloudLightning,
  'hugeicons-cloud-moon-rain': HugeCloudMoonRain,
  'hugeicons-cloud-rain': HugeCloudRain,
  'hugeicons-cloud-rain-wind': HugeCloudRainWind,
  'hugeicons-cloud-snow': HugeCloudSnow,
  'hugeicons-cloud-sun-rain': HugeCloudSunRain,
  'hugeicons-cloud-upload': HugeCloudUpload,
  'hugeicons-coffee-02': HugeCoffee02,
  'hugeicons-cog': HugeCog,
  'hugeicons-compass': HugeCompass,
  'hugeicons-computer-terminal-01': HugeComputerTerminal01,
  'hugeicons-contrast': HugeContrast,
  'hugeicons-copy-01': HugeCopy01,
  'hugeicons-credit-card': HugeCreditCard,
  'hugeicons-crop': HugeCrop,
  'hugeicons-cross': HugeCross,
  'hugeicons-crown': HugeCrown,
  'hugeicons-delete-02': HugeDelete02,
  'hugeicons-disc-3': HugeDisc3,
  'hugeicons-download-01': HugeDownload01,
  'hugeicons-download-04': HugeDownload04,
  'hugeicons-droplet': HugeDroplet,
  'hugeicons-equal-not': HugeEqualNot,
  'hugeicons-ev-charger': HugeEvCharger,
  'hugeicons-expand': HugeExpand,
  'hugeicons-eye-closed': HugeEyeClosed,
  'hugeicons-eye-off': HugeEyeOff,
  'hugeicons-fan': HugeFan,
  'hugeicons-fast-forward': HugeFastForward,
  'hugeicons-favourite': HugeFavourite,
  'hugeicons-file-check': HugeFileCheck,
  'hugeicons-file-clock': HugeFileClock,
  'hugeicons-file-plus': HugeFilePlus,
  'hugeicons-file-sliders': HugeFileSliders,
  'hugeicons-file-x': HugeFileX,
  'hugeicons-filter-horizontal': HugeFilterHorizontal,
  'hugeicons-finger-print': HugeFingerPrint,
  'hugeicons-flag': HugeFlag,
  'hugeicons-flame': HugeFlame,
  'hugeicons-flash': HugeFlash,
  'hugeicons-folder-clock': HugeFolderClock,
  'hugeicons-folder-open': HugeFolderOpen,
  'hugeicons-forklift': HugeForklift,
  'hugeicons-frame': HugeFrame,
  'hugeicons-gallery-horizontal': HugeGalleryHorizontal,
  'hugeicons-gallery-horizontal-end': HugeGalleryHorizontalEnd,
  'hugeicons-gallery-vertical': HugeGalleryVertical,
  'hugeicons-gallery-vertical-end': HugeGalleryVerticalEnd,
  'hugeicons-gauge': HugeGauge,
  'hugeicons-gavel': HugeGavel,
  'hugeicons-ghost': HugeGhost,
  'hugeicons-gift': HugeGift,
  'hugeicons-globe-02': HugeGlobe02,
  'hugeicons-hammer': HugeHammer,
  'hugeicons-headphones': HugeHeadphones,
  'hugeicons-home-03': HugeHome03,
  'hugeicons-hourglass': HugeHourglass,
  'hugeicons-house-wifi': HugeHouseWifi,
  'hugeicons-infinity': HugeInfinity,
  'hugeicons-info': HugeInfo,
  'hugeicons-kanban': HugeKanban,
  'hugeicons-key-01': HugeKey01,
  'hugeicons-key-round': HugeKeyRound,
  'hugeicons-layers-01': HugeLayers01,
  'hugeicons-layout-dashboard': HugeLayoutDashboard,
  'hugeicons-leaf': HugeLeaf,
  'hugeicons-lightbulb': HugeLightbulb,
  'hugeicons-lightbulb-off': HugeLightbulbOff,
  'hugeicons-link-01': HugeLink01,
  'hugeicons-link-square-02': HugeLinkSquare02,
  'hugeicons-list': HugeList,
  'hugeicons-loading-01': HugeLoading01,
  'hugeicons-loading-02': HugeLoading02,
  'hugeicons-loading-03': HugeLoading03,
  'hugeicons-location-01': HugeLocation01,
  'hugeicons-lock-keyhole': HugeLockKeyhole,
  'hugeicons-lock-keyhole-open': HugeLockKeyholeOpen,
  'hugeicons-login-01': HugeLogin01,
  'hugeicons-logout-01': HugeLogout01,
  'hugeicons-mail-01': HugeMail01,
  'hugeicons-mail-check': HugeMailCheck,
  'hugeicons-mail-open': HugeMailOpen,
  'hugeicons-map-pin-off': HugeMapPinOff,
  'hugeicons-maximize-01': HugeMaximize01,
  'hugeicons-megaphone': HugeMegaphone,
  'hugeicons-menu-01': HugeMenu01,
  'hugeicons-message-01': HugeMessage01,
  'hugeicons-message-circle': HugeMessageCircle,
  'hugeicons-message-circle-code': HugeMessageCircleCode,
  'hugeicons-message-circle-dashed': HugeMessageCircleDashed,
  'hugeicons-message-circle-heart': HugeMessageCircleHeart,
  'hugeicons-message-circle-more': HugeMessageCircleMore,
  'hugeicons-message-circle-off': HugeMessageCircleOff,
  'hugeicons-message-circle-plus': HugeMessageCirclePlus,
  'hugeicons-message-circle-warning': HugeMessageCircleWarning,
  'hugeicons-message-circle-x': HugeMessageCircleX,
  'hugeicons-message-square-code': HugeMessageSquareCode,
  'hugeicons-message-square-dashed': HugeMessageSquareDashed,
  'hugeicons-message-square-diff': HugeMessageSquareDiff,
  'hugeicons-message-square-dot': HugeMessageSquareDot,
  'hugeicons-message-square-heart': HugeMessageSquareHeart,
  'hugeicons-message-square-more': HugeMessageSquareMore,
  'hugeicons-message-square-off': HugeMessageSquareOff,
  'hugeicons-message-square-plus': HugeMessageSquarePlus,
  'hugeicons-message-square-quote': HugeMessageSquareQuote,
  'hugeicons-message-square-share': HugeMessageSquareShare,
  'hugeicons-message-square-text': HugeMessageSquareText,
  'hugeicons-message-square-warning': HugeMessageSquareWarning,
  'hugeicons-message-square-x': HugeMessageSquareX,
  'hugeicons-mic': HugeMic,
  'hugeicons-mic-off': HugeMicOff,
  'hugeicons-minimize-01': HugeMinimize01,
  'hugeicons-minus-sign': HugeMinusSign,
  'hugeicons-moon-02': HugeMoon02,
  'hugeicons-moon-star': HugeMoonStar,
  'hugeicons-more-horizontal': HugeMoreHorizontal,
  'hugeicons-more-vertical': HugeMoreVertical,
  'hugeicons-move-down': HugeMoveDown,
  'hugeicons-move-left': HugeMoveLeft,
  'hugeicons-move-right': HugeMoveRight,
  'hugeicons-move-up': HugeMoveUp,
  'hugeicons-music-3': HugeMusic3,
  'hugeicons-nfc': HugeNfc,
  'hugeicons-notification-01': HugeNotification01,
  'hugeicons-octagon-alert': HugeOctagonAlert,
  'hugeicons-orbit': HugeOrbit,
  'hugeicons-paintbrush': HugePaintbrush,
  'hugeicons-panel-bottom': HugePanelBottom,
  'hugeicons-panel-bottom-close': HugePanelBottomClose,
  'hugeicons-panel-bottom-open': HugePanelBottomOpen,
  'hugeicons-panel-left': HugePanelLeft,
  'hugeicons-panel-left-close': HugePanelLeftClose,
  'hugeicons-panel-left-open': HugePanelLeftOpen,
  'hugeicons-panel-right': HugePanelRight,
  'hugeicons-panel-right-close': HugePanelRightClose,
  'hugeicons-panel-right-open': HugePanelRightOpen,
  'hugeicons-panel-top': HugePanelTop,
  'hugeicons-panel-top-close': HugePanelTopClose,
  'hugeicons-panel-top-open': HugePanelTopOpen,
  'hugeicons-party-popper': HugePartyPopper,
  'hugeicons-pause': HugePause,
  'hugeicons-pencil-edit-02': HugePencilEdit02,
  'hugeicons-phone': HugePhone,
  'hugeicons-phone-call': HugePhoneCall,
  'hugeicons-phone-incoming': HugePhoneIncoming,
  'hugeicons-phone-outgoing': HugePhoneOutgoing,
  'hugeicons-pickaxe': HugePickaxe,
  'hugeicons-pin': HugePin,
  'hugeicons-pin-off': HugePinOff,
  'hugeicons-plane-takeoff': HugePlaneTakeoff,
  'hugeicons-play': HugePlay,
  'hugeicons-plug-zap': HugePlugZap,
  'hugeicons-plus-sign': HugePlusSign,
  'hugeicons-power': HugePower,
  'hugeicons-preference-horizontal': HugePreferenceHorizontal,
  'hugeicons-preference-vertical': HugePreferenceVertical,
  'hugeicons-printer': HugePrinter,
  'hugeicons-radio': HugeRadio,
  'hugeicons-radio-tower': HugeRadioTower,
  'hugeicons-redo-02': HugeRedo02,
  'hugeicons-refresh': HugeRefresh,
  'hugeicons-refresh-ccw': HugeRefreshCcw,
  'hugeicons-refresh-ccw-dot': HugeRefreshCcwDot,
  'hugeicons-refresh-cw-off': HugeRefreshCwOff,
  'hugeicons-repeat': HugeRepeat,
  'hugeicons-reply': HugeReply,
  'hugeicons-rewind': HugeRewind,
  'hugeicons-rocket-01': HugeRocket01,
  'hugeicons-rotate-ccw': HugeRotateCcw,
  'hugeicons-rotate-ccw-key': HugeRotateCcwKey,
  'hugeicons-rotate-clockwise': HugeRotateClockwise,
  'hugeicons-rotate-left-01': HugeRotateLeft01,
  'hugeicons-rotate-right-01': HugeRotateRight01,
  'hugeicons-route': HugeRoute,
  'hugeicons-router': HugeRouter,
  'hugeicons-save': HugeSave,
  'hugeicons-scissors': HugeScissors,
  'hugeicons-scissors-line-dashed': HugeScissorsLineDashed,
  'hugeicons-search-01': HugeSearch01,
  'hugeicons-send-horizontal': HugeSendHorizontal,
  'hugeicons-sent': HugeSent,
  'hugeicons-settings-02': HugeSettings02,
  'hugeicons-settings-04': HugeSettings04,
  'hugeicons-settings-05': HugeSettings05,
  'hugeicons-share-03': HugeShare03,
  'hugeicons-share-08': HugeShare08,
  'hugeicons-shield-check': HugeShieldCheck,
  'hugeicons-shopping-bag': HugeShoppingBag,
  'hugeicons-shopping-cart': HugeShoppingCart,
  'hugeicons-shrink': HugeShrink,
  'hugeicons-shuffle': HugeShuffle,
  'hugeicons-signal-full-01': HugeSignalFull01,
  'hugeicons-signal-high': HugeSignalHigh,
  'hugeicons-signal-low': HugeSignalLow,
  'hugeicons-signal-medium': HugeSignalMedium,
  'hugeicons-signal-zero': HugeSignalZero,
  'hugeicons-skip-back': HugeSkipBack,
  'hugeicons-skip-forward': HugeSkipForward,
  'hugeicons-sliders-horizontal': HugeSlidersHorizontal,
  'hugeicons-sliders-vertical': HugeSlidersVertical,
  'hugeicons-snowflake': HugeSnowflake,
  'hugeicons-sparkle': HugeSparkle,
  'hugeicons-sparkles': HugeSparkles,
  'hugeicons-square-arrow-out-down-left': HugeSquareArrowOutDownLeft,
  'hugeicons-square-arrow-out-down-right': HugeSquareArrowOutDownRight,
  'hugeicons-square-arrow-out-up-left': HugeSquareArrowOutUpLeft,
  'hugeicons-square-arrow-out-up-right': HugeSquareArrowOutUpRight,
  'hugeicons-square-dashed-kanban': HugeSquareDashedKanban,
  'hugeicons-square-kanban': HugeSquareKanban,
  'hugeicons-square-lock-02': HugeSquareLock02,
  'hugeicons-square-plus': HugeSquarePlus,
  'hugeicons-square-unlock-02': HugeSquareUnlock02,
  'hugeicons-square-x': HugeSquareX,
  'hugeicons-star': HugeStar,
  'hugeicons-sun-03': HugeSun03,
  'hugeicons-sun-dim': HugeSunDim,
  'hugeicons-sun-medium': HugeSunMedium,
  'hugeicons-sun-moon': HugeSunMoon,
  'hugeicons-sunrise': HugeSunrise,
  'hugeicons-sunset': HugeSunset,
  'hugeicons-tag': HugeTag,
  'hugeicons-target-01': HugeTarget01,
  'hugeicons-temperature': HugeTemperature,
  'hugeicons-thumbs-down': HugeThumbsDown,
  'hugeicons-thumbs-up': HugeThumbsUp,
  'hugeicons-timer': HugeTimer,
  'hugeicons-timer-off': HugeTimerOff,
  'hugeicons-toggle-left': HugeToggleLeft,
  'hugeicons-toggle-right': HugeToggleRight,
  'hugeicons-trash': HugeTrash,
  'hugeicons-trending-down': HugeTrendingDown,
  'hugeicons-trending-up': HugeTrendingUp,
  'hugeicons-triangle-alert': HugeTriangleAlert,
  'hugeicons-trophy': HugeTrophy,
  'hugeicons-umbrella': HugeUmbrella,
  'hugeicons-undo-02': HugeUndo02,
  'hugeicons-unplug': HugeUnplug,
  'hugeicons-upload-01': HugeUpload01,
  'hugeicons-upload-04': HugeUpload04,
  'hugeicons-user': HugeUser,
  'hugeicons-user-round': HugeUserRound,
  'hugeicons-users': HugeUsers,
  'hugeicons-users-round': HugeUsersRound,
  'hugeicons-view': HugeView,
  'hugeicons-volume-01': HugeVolume01,
  'hugeicons-volume-high': HugeVolumeHigh,
  'hugeicons-volume-mute-01': HugeVolumeMute01,
  'hugeicons-volume-off': HugeVolumeOff,
  'hugeicons-volume-x': HugeVolumeX,
  'hugeicons-wallet': HugeWallet,
  'hugeicons-wand-sparkles': HugeWandSparkles,
  'hugeicons-waves': HugeWaves,
  'hugeicons-wifi-01': HugeWifi01,
  'hugeicons-wifi-02': HugeWifi02,
  'hugeicons-wifi-circle': HugeWifiCircle,
  'hugeicons-wifi-cog': HugeWifiCog,
  'hugeicons-wifi-connected-01': HugeWifiConnected01,
  'hugeicons-wifi-connected-02': HugeWifiConnected02,
  'hugeicons-wifi-connected-03': HugeWifiConnected03,
  'hugeicons-wifi-disconnected-01': HugeWifiDisconnected01,
  'hugeicons-wifi-disconnected-02': HugeWifiDisconnected02,
  'hugeicons-wifi-disconnected-03': HugeWifiDisconnected03,
  'hugeicons-wifi-disconnected-04': HugeWifiDisconnected04,
  'hugeicons-wifi-error-01': HugeWifiError01,
  'hugeicons-wifi-error-02': HugeWifiError02,
  'hugeicons-wifi-full-signal': HugeWifiFullSignal,
  'hugeicons-wifi-high': HugeWifiHigh,
  'hugeicons-wifi-location': HugeWifiLocation,
  'hugeicons-wifi-lock': HugeWifiLock,
  'hugeicons-wifi-low': HugeWifiLow,
  'hugeicons-wifi-low-signal': HugeWifiLowSignal,
  'hugeicons-wifi-medium-signal': HugeWifiMediumSignal,
  'hugeicons-wifi-off-01': HugeWifiOff01,
  'hugeicons-wifi-off-02': HugeWifiOff02,
  'hugeicons-wifi-pen': HugeWifiPen,
  'hugeicons-wifi-square': HugeWifiSquare,
  'hugeicons-wifi-sync': HugeWifiSync,
  'hugeicons-wifi-unlock': HugeWifiUnlock,
  'hugeicons-wifi-zero': HugeWifiZero,
  'hugeicons-zoom-in': HugeZoomIn,
  'hugeicons-zoom-out': HugeZoomOut,
} satisfies Record<string, ZeroAnimatedIconComponent>;

export type ZeroAnimatedIconName = keyof typeof zeroAnimatedIcons;

export const zeroAnimatedIconNames = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.keys(zeroAnimatedIcons),
) as readonly ZeroAnimatedIconName[];

/**
 * Return the animated icon component registered for a canonical icon name.
 *
 * Names are kebab-case and match the generated Animate UI icon filenames.
 */
export function getZeroAnimatedIcon(name: ZeroAnimatedIconName): ZeroAnimatedIconComponent {
  return zeroAnimatedIcons[name];
}

/**
 * Return true when `name` is available in Zero's default animated icon pack.
 *
 * Use this to validate config files or schema metadata before rendering a
 * dynamic icon by name.
 */
export function hasZeroAnimatedIcon(name: string): name is ZeroAnimatedIconName {
  return Object.prototype.hasOwnProperty.call(zeroAnimatedIcons, name);
}

/**
 * Resolve a user/config supplied icon name to a component, returning null for
 * missing names instead of throwing during render.
 */
export function resolveZeroAnimatedIcon(name: string): ZeroAnimatedIconComponent | null {
  return hasZeroAnimatedIcon(name) ? zeroAnimatedIcons[name] : null;
}
