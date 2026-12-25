"""Upload datasets/sansqrit_com_hf/ to Hugging Face Hub."""
import argparse
from pathlib import Path

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--repo", default="sansqrit/sansqrit-com-quantum-corpus")
    p.add_argument("--private", action="store_true")
    args = p.parse_args()
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(repo_id=args.repo, repo_type="dataset", private=args.private, exist_ok=True)
    folder = Path(__file__).resolve().parent
    api.upload_folder(folder_path=str(folder), repo_id=args.repo, repo_type="dataset")
    print(f"Uploaded {folder} to https://huggingface.co/datasets/{args.repo}")

if __name__ == "__main__":
    main()
