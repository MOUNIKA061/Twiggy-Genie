import type { ApprovalAction, GenieApprovalPreview } from '@twiggy/shared';
import { Clock, ShieldCheck } from 'lucide-react';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Alert } from '../ui/Field.js';

interface ApprovalCardProps {
  preview: GenieApprovalPreview;
  isSubmitting: boolean;
  onAction: (confirmationId: string, action: ApprovalAction) => void;
}

export function ApprovalCard({ preview, isSubmitting, onAction }: ApprovalCardProps) {
  const needsHighValueStep = preview.requires_high_value_approval && !preview.high_value_approved;

  return (
    <div className="rounded-xl border-2 border-brand-200 bg-brand-50/70 p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-brand-700" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-stone-900">
            Order Preview — Explicit Approval Required
          </h3>
        </div>
        <Badge variant="neutral">
          <Clock className="mr-1 h-3 w-3" aria-hidden="true" />
          Expires {new Date(preview.expires_at).toLocaleTimeString()}
        </Badge>
      </div>

      <p className="mt-1 text-xs text-stone-600">
        From <strong className="text-stone-900">{preview.restaurant_name}</strong> · Est. ~
        {preview.estimated_delivery_minutes} mins
        {preview.delivery_address ? ` · ${preview.delivery_address}` : ''}
      </p>

      <ul className="mt-3 divide-y divide-brand-100 rounded-lg border border-brand-100 bg-white px-3">
        {preview.items.map((item) => (
          <li
            key={item.dish_id}
            className="flex items-center justify-between py-2 text-xs text-stone-800"
          >
            <span>
              {item.name} × {item.quantity}
            </span>
            <span className="font-medium tabular-nums">₹{item.line_total_inr}</span>
          </li>
        ))}
      </ul>

      <dl className="mt-3 space-y-1 text-xs tabular-nums text-stone-700">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd>₹{preview.subtotal_inr}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Delivery fee</dt>
          <dd>₹{preview.delivery_fee_inr}</dd>
        </div>
        <div className="flex justify-between text-sm font-semibold text-stone-900">
          <dt>Total</dt>
          <dd>₹{preview.total_inr}</dd>
        </div>
      </dl>

      {preview.warnings.length > 0 ? (
        <div className="mt-3 space-y-2">
          {preview.warnings.map((w, i) => (
            <Alert key={i} variant="warning">
              {w}
            </Alert>
          ))}
        </div>
      ) : null}

      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        {needsHighValueStep ? (
          <Button
            className="flex-1"
            variant="secondary"
            disabled={isSubmitting}
            onClick={() => onAction(preview.confirmation_id, 'approve_high_value')}
          >
            {isSubmitting
              ? 'Approving…'
              : `Step 1: Approve High-Value Order (₹${preview.total_inr})`}
          </Button>
        ) : (
          <Button
            className="flex-1"
            disabled={isSubmitting}
            onClick={() => onAction(preview.confirmation_id, 'confirm_order')}
          >
            {isSubmitting ? 'Placing order…' : `Confirm & Place Order (₹${preview.total_inr})`}
          </Button>
        )}

        <Button
          variant="ghost"
          disabled={isSubmitting}
          onClick={() => onAction(preview.confirmation_id, 'decline_order')}
          className="text-rose-700 hover:bg-rose-50"
        >
          Decline
        </Button>
      </div>
    </div>
  );
}
