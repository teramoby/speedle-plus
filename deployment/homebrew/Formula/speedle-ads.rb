# typed: false
# frozen_string_literal: true

class SpeedleAds < Formula
  desc "Authorization decision service for Speedle"
  homepage "https://engine.speedle.io"
  license "UPL-1.0"

  livecheck do
    url :stable
    strategy :github_latest
  end

  on_macos do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-ads_darwin_arm64"
      sha256 "5f502780ff9ed2ce7775e434174fbe4234b2916c359ae06ca8c9bff49cc458c2"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-ads_darwin_amd64"
      sha256 "39c32ada976cd4a0cef5fd927a460903c94d2f5d9569470d22ec0dcf98a4c630"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-ads_linux_arm64"
      sha256 "97b846b1aa7ec0312efde2a6b8d4d11de023d0327dfeb7161c667e6a21185fc9"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.0/speedle-ads_linux_amd64"
      sha256 "3fcd23181c4efbde055c346c87e2914d1cda3dfaf6007f36c553c1e46f1b4282"
    end
  end

  def install
    binaries = Dir["#{name}_*"]
    odie "Expected one #{name} release binary, found #{binaries.inspect}" if binaries.length != 1

    bin.install binaries.fetch(0) => name
    # The same directory PMS uses. A fresh prefix does not have it until install.
    (var/"speedle").mkpath
    (var/"log").mkpath
  end

  service do
    run [
      opt_bin/"speedle-ads",
      "--store-type",
      "file",
      "--filestore-loc",
      var/"speedle/policies.json",
      "--endpoint",
      "127.0.0.1:6734",
      "--insecure=true",
    ]
    keep_alive true
    working_dir var/"speedle"
    log_path var/"log/speedle-ads.log"
    error_log_path var/"log/speedle-ads.log"
  end

  test do
    assert_path_exists var/"speedle"
    assert_path_exists var/"log"
    system bin/"speedle-ads", "--help"
  end
end
