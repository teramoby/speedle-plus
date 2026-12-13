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
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/spctl_darwin_arm64"
      sha256 "b50aa360965c035b7094b09722df00c7be2df78f963d4305bd287405096051ab"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/spctl_darwin_amd64"
      sha256 "34bd0e987bc6860e00eb6ab9cac7ce5595dd654ec63cb63be6014f2661536223"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/spctl_linux_arm64"
      sha256 "c0abd500f55807193e92e579dd82bb0d630ba9202a1b6da03bb08f0891db8449"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/spctl_linux_amd64"
      sha256 "6115deb4b3ed5edeea93a98c10343c17e1f3154eb583548dd77650f269534e7c"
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
