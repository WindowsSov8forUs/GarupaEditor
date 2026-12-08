import { useEffect, useState } from "react";
import { listRecordingEncoders, type RecordingEncoderOption } from "../app/videoExport/videoEncoderChoice";

/** The encoders this device can record with; null until the device has answered (asked once per run). */
export function useRecordingEncoders(): readonly RecordingEncoderOption[] | null {
  const [list, setList] = useState<readonly RecordingEncoderOption[] | null>(null);
  useEffect(() => {
    let current = true;
    void listRecordingEncoders().then(value => { if (current) setList(value); });
    return () => { current = false; };
  }, []);
  return list;
}
