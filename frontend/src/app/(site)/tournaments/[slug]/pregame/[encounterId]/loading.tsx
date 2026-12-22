import { RoomSkeleton } from "./_components/RoomSkeleton";

/** The room's own: without it the route held the tournament page's header and tabs, which the room does not have. */
export default function Loading() {
  return <RoomSkeleton />;
}
