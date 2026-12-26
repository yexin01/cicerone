/** The Cicerone UI kit. Import from here: `import { Button, toast } from '../../components/ui/index.ts'`. */
export { cn } from './cn.ts';
export { DAY_COLOR_HEX, dayColor, type DayColor } from './dayColors.ts';
export { safeExternalUrl, displayHost } from './url.ts';
export {
  useTheme,
  setThemePreference,
  type Theme,
  type ThemePreference,
  type ResolvedTheme,
} from './theme.ts';
export { transitions, EASE_STANDARD, EASE_EMPHASIZED } from './motion.ts';
export type { Tone, StatusTone } from './tones.ts';

// actions
export { Button, type ButtonProps } from './Button.tsx';
export { IconButton, type IconButtonProps } from './IconButton.tsx';
export { LinkButton, type LinkButtonProps } from './LinkButton.tsx';
export { buttonClass, type ButtonVariant, type ButtonSize, type ButtonStyleOptions } from './buttonStyles.ts';

// inputs
export { Field, type FieldProps } from './Field.tsx';
export { useFieldControl, controlClass, type FieldControl } from './fieldContext.ts';
export { Input, type InputProps } from './Input.tsx';
export { Textarea, type TextareaProps } from './Textarea.tsx';
export { Select, type SelectProps, type SelectOption } from './Select.tsx';
export { CurrencySelect, type CurrencySelectProps } from './CurrencySelect.tsx';
export { Checkbox, type CheckboxProps } from './Checkbox.tsx';
export { Switch, type SwitchProps } from './Switch.tsx';
export { RadioGroup, type RadioGroupProps, type RadioOption } from './RadioGroup.tsx';
export { SegmentedControl, type SegmentedControlProps, type SegmentOption } from './SegmentedControl.tsx';
export { Slider, type SliderProps } from './Slider.tsx';
export { Stepper, type StepperProps } from './Stepper.tsx';
export { Chip, ToggleChip, type ChipProps, type ToggleChipProps } from './Chip.tsx';
export { DateInput, type DateInputProps } from './DateInput.tsx';
export { TimeInput, type TimeInputProps } from './TimeInput.tsx';
export { Combobox, type ComboboxProps } from './Combobox.tsx';

// display
export { Badge, type BadgeProps } from './Badge.tsx';
export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardBody,
  CardFooter,
  type CardProps,
} from './Card.tsx';
export { Separator, type SeparatorProps } from './Separator.tsx';
export { Avatar, type AvatarProps } from './Avatar.tsx';
export { Skeleton, type SkeletonProps } from './Skeleton.tsx';
export { Spinner, type SpinnerProps } from './Spinner.tsx';
export { Progress, type ProgressProps } from './Progress.tsx';
export { Kbd } from './Kbd.tsx';
export { Callout, type CalloutProps } from './Callout.tsx';
export { EmptyState, type EmptyStateProps } from './EmptyState.tsx';
export { ErrorState, type ErrorStateProps } from './ErrorState.tsx';
export { LoadingBlock, type LoadingBlockProps } from './LoadingBlock.tsx';
export { VisuallyHidden } from './VisuallyHidden.tsx';
export { Collapsible, type CollapsibleProps } from './Collapsible.tsx';
export { onDemand, type OnDemandViews } from './onDemand.tsx';

// overlays
export { Dialog, type DialogProps } from './Dialog.tsx';
export { DialogUnavailable } from './DialogUnavailable.tsx';
export { Sheet, type SheetProps } from './Sheet.tsx';
export { ConfirmDialog, type ConfirmDialogProps } from './ConfirmDialog.tsx';
export { ConfirmHost } from './ConfirmHost.tsx';
export { confirm, type ConfirmOptions } from './confirm.ts';
export { Popover, type PopoverProps } from './Popover.tsx';
export { Menu, type MenuProps } from './Menu.tsx';
export {
  MenuItem,
  MenuCheckboxItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuLabel,
  type MenuItemProps,
  type MenuCheckboxItemProps,
  type MenuRadioGroupProps,
  type MenuRadioItemProps,
} from './MenuItem.tsx';
export { Tooltip, type TooltipProps } from './Tooltip.tsx';
export { Toaster } from './Toaster.tsx';
export { toast, type ToastOptions, type ToastAction, type ToastPromiseMessages } from './toast.ts';

// navigation
export { Tabs, TabList, Tab, TabPanel, type TabsProps, type TabProps, type TabPanelProps } from './Tabs.tsx';

// content from elsewhere
export { MarkdownText } from './MarkdownText.tsx';
export { SandboxedHtml, type SandboxedHtmlProps } from './SandboxedHtml.tsx';
export { ExternalLink, type ExternalLinkProps } from './ExternalLink.tsx';

// hooks
export * from './hooks/index.ts';
