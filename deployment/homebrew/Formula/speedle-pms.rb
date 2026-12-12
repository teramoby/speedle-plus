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
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-pms_darwin_arm64"
      sha256 "b0abbd4d55e58a1b003c79db01062afd8dc2186c07415812b4f7ebf425068123"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-pms_darwin_amd64"
      sha256 "17d6c2889e2466b960551d040a6a5fe2457768284bf2727b1c5becc9799320e8"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-pms_linux_arm64"
      sha256 "909ccfb7924fb5ac996583f457d41b24e6199b6314b00cacebdee75a21d79d0b"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-pms_linux_amd64"
      sha256 "634c8ebc5ea7a265bc917126ecaff68fefd0aff8813181af84c8bf3dda4e1540"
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
