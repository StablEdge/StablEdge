import { SkeletonBar } from "./SkeletonBar";

export function ChatPaneSkeleton() {
  return (
    <div className="relative flex-1 min-h-0" aria-hidden>
      <div className="absolute inset-0 overflow-y-auto px-6 py-8">
        <div className="max-w-3xl mx-auto space-y-6">
          <SkeletonBar className="h-20 w-full rounded-lg" />

          <SkeletonBar className="h-28 w-full rounded-lg" />
        </div>
      </div>

      <div className="absolute inset-x-0 bottom-0 p-6 pt-2">
        <div className="max-w-3xl mx-auto">
          <SkeletonBar className="h-28 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}
