import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { LimitsView, type LimitsViewProps } from "@/components/account/Limits";
import { entryLimitView, type EntryLimitData } from "@/lib/chain/entry-limit";
import { awayView, type AwayData } from "@/lib/chain/protections";
import "@/app/(app)/wallet/advance-sheet.css";

const NOW = 1_800_000_000;
const DAY = 86_400;
const noop = () => {};

const entry = (l: Partial<EntryLimitData>) => entryLimitView({ gemas: 0, pendingGemas: 0, pendingAt: 0, windowStart: 0, windowUsed: 0, ...l }, NOW);

const away = (a: Partial<AwayData>) => awayView({ breakUntil: 0, selfExclusionUntil: 0, ...a }, NOW);

const meta = {
  title: "Components/account/Limits",
  component: LimitsView,
  render: (args) => (
    <div style={{ maxWidth: 420 }}>
      <LimitsView {...args} />
    </div>
  ),
  args: { entry: entry({}), away: away({}), now: NOW, busy: null, error: null, onSetEntry: noop, onStartBreak: noop, onStartSelfExclusion: noop } satisfies LimitsViewProps,
  argTypes: { entry: { control: false }, onSetEntry: { control: false }, away: { control: false }, onStartBreak: { control: false }, onStartSelfExclusion: { control: false } },
} satisfies Meta<typeof LimitsView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing set: no Entry Limit. */
export const NothingSet: Story = {};
/** An Entry Limit with part of the 7 days used. */
export const EntryLimitInForce: Story = { args: { entry: entry({ gemas: 2_500, windowStart: NOW - 2 * DAY, windowUsed: 1_500 }) } };
/** The limit is used up: entries are refused until the period resets. */
export const EntryLimitReached: Story = { args: { entry: entry({ gemas: 1_000, windowStart: NOW - DAY, windowUsed: 1_000 }) } };
/** A raise waits 24 hours before it applies. */
export const EntryRaisePending: Story = { args: { entry: entry({ gemas: 500, pendingGemas: 2_500, pendingAt: NOW + 20 * 3_600 }) } };
/** Removing the limit also waits 24 hours. */
export const EntryRemovalPending: Story = { args: { entry: entry({ gemas: 1_000, pendingGemas: 0, pendingAt: NOW + 3 * 3_600 }) } };
export const Loading: Story = { args: { entry: null, away: null } };
/** A Break running: the end date, and only longer choices are offered. */
export const OnABreak: Story = { args: { away: away({ breakUntil: NOW + 10 * DAY }) } };
/** A Self-Excluded Player: the end date shows and the Break cannot be ended either. */
export const SelfExcluded: Story = { args: { away: away({ selfExclusionUntil: NOW + 400 * DAY, breakUntil: NOW + 3 * DAY }) } };
/** The longest Break is already running: nothing longer to offer. */
export const LongestBreak: Story = { args: { away: away({ breakUntil: NOW + 42 * DAY }) } };
export const StartingABreak: Story = { args: { busy: "break" } };
export const Saving: Story = { args: { entry: entry({ gemas: 1_000 }), busy: "entry" } };
export const SaveFailed: Story = { args: { error: "That didn’t go through. Try again." } };
