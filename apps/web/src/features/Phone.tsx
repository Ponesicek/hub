import makeQrCode from "qrcode-generator";

import { Modal } from "~/components/form.tsx";

export const Phone = ({ link, onClose }: { readonly link: string; readonly onClose: () => void }) => {
  const code = makeQrCode(0, "M");
  code.addData(link);
  code.make();
  return (
    <Modal onClose={onClose} title="Open the hub on your phone" className="max-w-sm">
      <p className="text-pretty text-fg-3">Scan this with your phone’s camera. The code contains your key, so don’t show it to anyone else.</p>
      <img src={code.createDataURL(8, 16)} alt="Code to scan with your phone" className="mx-auto w-56 rounded-lg [image-rendering:pixelated]" />
      <p className="text-pretty text-fg-3">Then choose “Add to Home screen” in the browser’s menu. On Android, the hub also shows up when you share something.</p>
    </Modal>
  );
};
