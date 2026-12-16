import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { EntryPicker } from "@/components/ui";

const meta = {
  title: "Components/ui/EntryPicker",
  component: EntryPicker,
  args: { value: 5, legend: "Entry", onChange: () => {} },
  argTypes: {
    value: { control: "inline-radio", options: [1, 5, 10] },
    maxAffordable: { control: "number" },
    onChange: { control: false },
    isDisabled: { control: false },
  },
  decorators: [(Story) => <div style={{ maxWidth: 420 }}><Story /></div>],
  render: function Render(args) {
    const [v, setV] = useState(args.value);
    return <EntryPicker {...args} value={v} onChange={setV} />;
  },
} satisfies Meta<typeof EntryPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

/** $1 / $5 / $10 (1 / 5 / 10 Gemas) on one rail: the emerald piece slides to the chosen entry. */
export const Default: Story = {};

/** Entries above what the Player can afford are dimmed and cannot be picked. */
export const LimitedChosenTooHigh: Story = { args: { value: 10, maxAffordable: 6 } };

/** Entries above what the Player can afford are disabled. */
export const Limited: Story = { args: { maxAffordable: 7 } };

export const NothingAffordable: Story = { args: { value: 5, maxAffordable: 0 } };
