"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MusicPicker } from "@/components/people/music-picker";
import { useAppToast } from "@/hooks/use-app-toast";
import { addLinkedPerson, MusicLinkError } from "@/lib/api/music-people-client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

type Role = "actor" | "director" | "both";

/**
 * "Add Person": search Music IP first. Picking someone adds a Movie
 * person linked to them; if nobody matches, the name is added to Music IP
 * first and then linked. Every role that can edit people uses this.
 */
export function AddPersonMusicDialog({
  defaultRole,
  triggerLabel = "Add Person",
  onAdded,
}: {
  defaultRole?: Role;
  triggerLabel?: string;
  onAdded: () => void;
}) {
  const toast = useAppToast();
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<Role | "">(defaultRole ?? "");
  const [busy, setBusy] = useState(false);
  const [existing, setExisting] = useState<{ id: string; name: string } | null>(null);

  const choose = async (music: { id: string; name: string }) => {
    setBusy(true);
    setExisting(null);
    try {
      await addLinkedPerson(music.id, role || undefined);
      toast.success(`${music.name} added, linked to Music IP`);
      setOpen(false);
      onAdded();
    } catch (err) {
      const found = err instanceof MusicLinkError ? (err.body.existing as { id: string; name: string } | null) : null;
      if (found) setExisting(found);
      toast.error(err instanceof Error ? err.message : "Could not add person");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setExisting(null);
          setRole(defaultRole ?? "");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" className="h-9 gap-2 bg-red-600 hover:bg-red-500 text-white border-0 shadow-lg shadow-red-900/30">
          <Plus className="h-4 w-4" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg bg-(--panel-solid) border-(--svf-border)/60">
        <DialogHeader>
          <DialogTitle className="text-(--text)">Add New Person</DialogTitle>
          <DialogDescription className="text-(--text-faint)">
            Find them in Music IP’s people list first. If they aren’t there, add them to Music IP from here.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label className="text-(--text)">Role</Label>
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger className="bg-(--bg-raise)/40 border-(--svf-border) text-(--text) h-10">
              <SelectValue placeholder="Select role…" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="actor">Actor</SelectItem>
              <SelectItem value="director">Director</SelectItem>
              <SelectItem value="both">Actor &amp; Director</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {open && <MusicPicker chooseLabel="Add" busy={busy} onChoose={choose} />}

        {existing && (
          <p className="text-sm text-(--text-faint)">
            Movie IP already has{" "}
            <Link href={`/people/${existing.id}`} className="text-(--svf-accent-bright) underline underline-offset-2">
              {existing.name}
            </Link>
            . Open them and use Link instead.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
