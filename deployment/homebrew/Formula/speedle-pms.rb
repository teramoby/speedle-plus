# typed: false
# frozen_string_literal: true

class SpeedlePms < Formula
  desc "Policy management service for Speedle"
  homepage "https://engine.speedle.io"
  license "UPL-1.0"

  livecheck do
    url :stable
    strategy :github_latest
  end

  on_macos do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-pms_darwin_arm64"
      sha256 "b828ee3699ec8e64262058d2354ba0ff64fda82766d7351a122accff153c5b70"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-pms_darwin_amd64"
      sha256 "25e4100965eeb35fff762ee6d1a982422f22c900722140c6a44d16d5cf4d196b"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-pms_linux_arm64"
      sha256 "3f6d43e1f690a308eeb9fe9cca155897c91c19b27c8a0fbf97448f18445d61ce"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-pms_linux_amd64"
      sha256 "7ef6fb1fa9d74c3de9c577691a12ae3a3cbca935df16edc4d3337dbf4e3bc997"
    end
  end

  def install
    binaries = Dir["#{name}_*"]
    odie "Expected one #{name} release binary, found #{binaries.inspect}" if binaries.length != 1

    bin.install binaries.fetch(0) => name
    # launchd and systemd refuse a missing WorkingDirectory. Create the shared
    # store directory here so a fresh prefix can start the service.
    (var/"speedle").mkpath
    (var/"log").mkpath
  end

  service do
    run [
      opt_bin/"speedle-pms",
      "--store-type",
      "file",
      "--filestore-loc",
      var/"speedle/policies.json",
      "--endpoint",
      "127.0.0.1:6733",
      "--insecure=true",
    ]
    keep_alive true
    working_dir var/"speedle"
    log_path var/"log/speedle-pms.log"
    error_log_path var/"log/speedle-pms.log"
  end

  test do
    assert_path_exists var/"speedle"
    assert_path_exists var/"log"
    system bin/"speedle-pms", "--help"
  end
end
