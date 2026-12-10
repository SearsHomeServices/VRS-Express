// "Send to VRS AI for review" (server/vrs-ai-review.ts). Any ticket. Hidden
// unless the server flag VRS_AI_REVIEW_BUTTON_ENABLED is on. VRS AI holds the
// ticket in its dashboard for an operator; it does not dial from here.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { useVrsAiReviewButtonEnabled } from "@/hooks/use-feature-flags";
import { apiRequest } from "@/lib/queryClient";

interface VrsAiReviewStatus {
  enabled: boolean;
  sent: boolean;
  callId: string | null;
  state: string | null;
  via: "bridge" | "direct" | null;
}

interface VrsAiReviewSent {
  kind: "sent";
  callId: string;
  state: string;
  held: boolean;
  duplicate: boolean;
  via: "bridge" | "direct";
  missingFields: string[];
}

const FIELD_LABELS: Record<string, string> = {
  brand: "brand",
  model_number: "model number",
  serial_number: "serial number",
  appliance_age: "appliance age",
  parts: "parts",
  labor_amount: "labor",
  customer_name: "customer name",
  service_address: "service address",
  cta_no: "dispatch / contract number",
  failure_cause: "failure cause",
};

function labelFields(fields: string[] | undefined): string {
  return (fields ?? []).map((f) => FIELD_LABELS[f] ?? f).join(", ");
}

export function VrsAiReviewButton({ submissionId }: { submissionId: number }) {
  const enabled = useVrsAiReviewButtonEnabled();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const statusKey = [`/api/submissions/${submissionId}/vrs-ai-review`];

  const { data: status, isLoading } = useQuery<VrsAiReviewStatus>({
    queryKey: statusKey,
    enabled,
  });

  const send = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/submissions/${submissionId}/vrs-ai-review`);
      return (await res.json()) as VrsAiReviewSent;
    },
    onSuccess: (result) => {
      const missing = labelFields(result.missingFields);
      toast({
        title: result.held ? "Sent to VRS AI for review" : "Sent to VRS AI — not held",
        description: [
          result.held
            ? `Call ${result.callId} is waiting in the VRS AI dashboard for an operator.`
            : `VRS AI answered "${result.state}" for call ${result.callId}, so it may dial without review. Check the VRS AI dashboard.`,
          missing ? `Not on the ticket: ${missing}.` : "",
        ].filter(Boolean).join(" "),
        variant: result.held ? undefined : "destructive",
      });
      queryClient.invalidateQueries({ queryKey: statusKey });
      queryClient.invalidateQueries({ queryKey: [`/api/submissions/${submissionId}`] });
    },
    onError: (error: Error & { body?: { missingFields?: string[] } }) => {
      const missing = labelFields(error.body?.missingFields);
      toast({
        title: "Not sent to VRS AI",
        description: [error.message, missing ? `Not on the ticket: ${missing}.` : ""].filter(Boolean).join(" "),
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: statusKey });
    },
  });

  if (!enabled) return null;

  const alreadySent = !!status?.sent;
  const disabled = isLoading || alreadySent || send.isPending || send.isSuccess;
  const reason = alreadySent
    ? `Already with VRS AI${status?.callId ? ` as call ${status.callId}` : ""}${status?.state ? ` (${status.state})` : ""}.`
    : "Sends this ticket to the VRS AI dashboard. It waits there for an operator and is not called until they approve it.";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* span: a disabled button gets no hover events, so the tooltip still shows */}
        <span className="inline-block w-full" tabIndex={disabled ? 0 : -1}>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={disabled}
            onClick={() => send.mutate()}
            data-testid="button-send-vrs-ai-review"
          >
            <Bot className="w-4 h-4 mr-2" />
            {send.isPending ? "Sending to VRS AI..." : alreadySent || send.isSuccess ? "Sent to VRS AI for review" : "Send to VRS AI for review"}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  );
}
