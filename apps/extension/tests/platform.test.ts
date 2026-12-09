import { describe, expect, it } from "vitest";
import { fileManagerName, inFileManager, revealVideoLabel } from "../src/shared/platform";

const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("file manager naming", () => {
  it("names the OS file manager from the user agent", () => {
    expect(fileManagerName(WINDOWS_UA)).toBe("资源管理器");
    expect(fileManagerName(MAC_UA)).toBe("Finder");
    expect(fileManagerName(LINUX_UA)).toBe("文件管理器");
  });

  it("spaces Latin names off from CJK text but not CJK names", () => {
    expect(revealVideoLabel(MAC_UA)).toBe("Finder 定位视频");
    expect(revealVideoLabel(WINDOWS_UA)).toBe("资源管理器定位视频");
    expect(inFileManager(MAC_UA)).toBe("在 Finder 中");
    expect(inFileManager(WINDOWS_UA)).toBe("在资源管理器中");
  });
});
