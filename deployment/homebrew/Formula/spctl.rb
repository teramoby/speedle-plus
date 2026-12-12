# typed: false
# frozen_string_literal: true

class Spctl < Formula
  desc "Command-line tool for Speedle authorization policies"
  homepage "https://engine.speedle.io"
  license "UPL-1.0"

  livecheck do
    url :stable
    strategy :github_latest
  end

  on_macos do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/spctl_darwin_arm64"
      sha256 "eefa81d059d6434912ad99db59579744d6f5f28edf8e2d482ba151cb44f81a8c"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/spctl_darwin_amd64"
      sha256 "ace97cefcb444796d37a1b9c143b1dcc00c0c9087fd0930102008cadf6d10459"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/spctl_linux_arm64"
      sha256 "8dea2b9674e9bd8fc93ba103823b70b3e4ba47baa8d818ad8fb26c8a3606e703"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/spctl_linux_amd64"
      sha256 "1c45184b4a3b895be6938c14453c82fbd42a21a5ebbbca819855bed72180e569"
    end
  end

  def install
    binaries = Dir["#{name}_*"]
    odie "Expected one #{name} release binary, found #{binaries.inspect}" if binaries.length != 1

    # macOS already has /usr/sbin/spctl (Apple Gatekeeper). Linux also gets spctl.
    bin.install binaries.fetch(0) => "speedle-spctl"
    bin.install_symlink bin/"speedle-spctl" => "spctl" if OS.linux?
  end

  def caveats
    <<~EOS
      On macOS this formula installs the speedle-spctl command and does not
      install a command named spctl. /usr/sbin/spctl is Apple Gatekeeper.
      On Linux the same program is also available as spctl.
    EOS
  end

  test do
    assert_match "Usage:", shell_output("#{bin}/speedle-spctl --help")
    if OS.linux?
      assert_match "Usage:", shell_output("#{bin}/spctl --help")
    else
      refute_path_exists bin/"spctl"
    end
  end
end
