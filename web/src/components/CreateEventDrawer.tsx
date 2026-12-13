"use client";

import { EventForm } from "./EventForm";
import { Drawer } from "./ui";

export function CreateEventDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Drawer open={open} onClose={onClose} title="Create event">
      <EventForm onCancel={onClose} onSaved={onClose} />
    </Drawer>
  );
}
