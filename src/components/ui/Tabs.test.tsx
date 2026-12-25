import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Tab, TabList, TabPanel, Tabs } from './Tabs.tsx';

const setup = (onValueChange = vi.fn()) =>
  render(
    <Tabs defaultValue="plan" onValueChange={onValueChange}>
      <TabList label="Trip sections">
        <Tab value="plan">Plan</Tab>
        <Tab value="budget">Budget</Tab>
        <Tab value="off" disabled>
          Off
        </Tab>
        <Tab value="pack">Packing</Tab>
      </TabList>
      <TabPanel value="plan">Plan content</TabPanel>
      <TabPanel value="budget">Budget content</TabPanel>
      <TabPanel value="pack" keepMounted>
        <input aria-label="Item" />
      </TabPanel>
    </Tabs>,
  );
const tab = (name: string) => screen.getByRole('tab', { name });

describe('Tabs', () => {
  it('links each tab to its panel and shows only the selected one', () => {
    setup();
    expect(screen.getByRole('tablist', { name: 'Trip sections' })).toBeInTheDocument();
    expect(tab('Plan')).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel', { name: 'Plan' });
    expect(tab('Plan')).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveTextContent('Plan content');
    expect(screen.queryByText('Budget content')).not.toBeInTheDocument();
  });

  it('is one tab stop; arrows, Home and End move and select, skipping disabled tabs', async () => {
    const onValueChange = vi.fn();
    setup(onValueChange);
    await userEvent.tab();
    expect(tab('Plan')).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(tab('Budget')).toHaveFocus();
    expect(tab('Budget')).toHaveAttribute('aria-selected', 'true');
    expect(onValueChange).toHaveBeenLastCalledWith('budget');
    await userEvent.keyboard('{ArrowRight}');
    expect(tab('Packing')).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(tab('Plan')).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(tab('Packing')).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(tab('Plan')).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(tab('Packing')).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });

  it('keeps a keepMounted panel in the DOM while hidden', () => {
    setup();
    expect(screen.getByLabelText('Item')).not.toBeVisible();
  });
});
