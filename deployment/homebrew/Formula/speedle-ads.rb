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
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-ads_darwin_arm64"
      sha256 "23e44d6a9de7dbd2e7b03f3672a65900587ceef75bf440a89425c551bf050bfe"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-ads_darwin_amd64"
      sha256 "30a7c1ed13640875515cc33e6f32cd837701887f87ebec1a5207519e0c2925b3"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-ads_linux_arm64"
      sha256 "451f57800d70dc0c6667aa229cc8366d1443ca74eb66dfd85f17b9f100952860"
    end
    on_intel do
      url "https://github.com/teramoby/speedle-plus/releases/download/v1.10.1/speedle-ads_linux_amd64"
      sha256 "5dbe6de2019d4b86b0c88c4a9e91fd822b27e07e6077d083d812be2f08dfda22"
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
